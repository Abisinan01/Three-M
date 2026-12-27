import { NavAllocateUseCase } from "@application/use_cases/mutual-fund/nav-allocatation-usecase";
import { OneTimeInvestmentUseCase } from "@application/use_cases/mutual-fund/one-time-investment.usecase";
import { PortfolioSummaryUseCase } from "@application/use_cases/portfolio/portfolio-summary.usecase";
import { ConfirmRedeemUseCase } from "@application/use_cases/portfolio/radeem/confirm-redeem-usecase";
import { RadeemInvestmentUseCase } from "@application/use_cases/portfolio/radeem/radeem-investments-usecase";
import { AnalyzeFailedInstallmentsUseCase } from "@application/use_cases/sip/analyze-failed-installments.usecase";
import { CancelSipUseCase } from "@application/use_cases/sip/cancel-sip-usecase";
import { ExecuteDueSipUseCase } from "@application/use_cases/sip/execute-due-sip.usecase";
import { PauseSipUseCase } from "@application/use_cases/sip/pause-sip-usecase";
import { ResumeSipUseCase } from "@application/use_cases/sip/resume-sip-usecase";
import { SipCreationUseCase } from "@application/use_cases/sip/sip-creation-usecase";
import { InvestmentType, PaymentMethod } from "@domain/enum/funds/investment.enums";
import { SipFrequency } from "@domain/enum/funds/sip.enums";
import { InvestmentModel } from "@infrastructure/databases/mongo_db/models/schemas/mutual-fund/investment.schema";
import { SipModel } from "@infrastructure/databases/mongo_db/models/schemas/mutual-fund/sip.schema";
import { SipInstallmentModel } from "@infrastructure/databases/mongo_db/models/schemas/mutual-fund/sip-intallment.schema";
import { PortfolioModel } from "@infrastructure/databases/mongo_db/models/schemas/portfolio/portfolio.schema";
import { PortfolioRepository } from "@infrastructure/databases/repository/portfolio/portfolio.repository";
import { WalletModel } from "@infrastructure/databases/mongo_db/models/schemas/user/wallet.schema";
import mongoose from "mongoose";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { balanceOf, clearDatabase, connect, createApp, dayInIndia, seedFund, seedUser } from "./app";

let app: ReturnType<typeof createApp>;
let userId: string;

beforeAll(() => connect("mutual_funds"));
afterAll(() => mongoose.disconnect());
beforeEach(async () => {
  await clearDatabase();
  app = createApp();
  userId = await seedUser(10_000);
  await seedFund();
});

const invest = (amount: number, key: string = crypto.randomUUID()) =>
  app.use(OneTimeInvestmentUseCase).execute(
    {
      schemeCode: "100",
      amount,
      paymentMethod: PaymentMethod.WALLET,
      investmentType: InvestmentType.ONETIME,
    } as never,
    userId,
    key,
  );
const allot = () => app.use(NavAllocateUseCase).execute();
const redeem = (amounts: { units?: number; amount?: number } = {}) =>
  app.use(ConfirmRedeemUseCase).execute({ userId, schemeCode: "100", ...amounts });
const holding = () => PortfolioModel.findOne({ userId }).lean();
const nav = (value: number, offset = 0) => ({
  schemeCode: "100",
  nav: value,
  navDate: dayInIndia(offset),
});

describe("one-time investment", () => {
  it("takes the money, then allots units at the NAV", async () => {
    await invest(1000);
    expect(await balanceOf(userId)).toBe(9_000);
    await allot();
    expect(await InvestmentModel.findOne()).toMatchObject({ status: "ALLOTTED", units: 20 });
    expect(await holding()).toMatchObject({ units: 20, investedAmount: 1000 });
  });

  it("charges once when the same request is sent twice", async () => {
    await invest(1000, "same");
    await invest(1000, "same").catch(() => {});
    expect(await balanceOf(userId)).toBe(9_000);
  });

  it("allots once when the job runs twice at once", async () => {
    await invest(1000);
    await Promise.all([allot(), allot()]);
    expect((await holding())?.units).toBe(20);
  });

  it("waits while the only NAV is from before the investment", async () => {
    app.market.navs = [nav(40, -1)];
    await invest(1000);
    await allot();
    expect((await InvestmentModel.findOne())?.status).toBe("INITIATED");
  });

  it("uses the first NAV after the investment when that day had none (weekend, holiday)", async () => {
    await invest(1000);
    app.market.navs = [nav(50, 2), nav(25, 1), nav(10, -1)];
    await allot();
    expect(await InvestmentModel.findOne()).toMatchObject({ status: "ALLOTTED", units: 40 });
  });

  it("leaves the investment waiting when the portfolio cannot be updated", async () => {
    await invest(1000);
    vi.spyOn(PortfolioRepository.prototype, "create").mockRejectedValueOnce(new Error("db down"));
    await allot();
    expect((await InvestmentModel.findOne())?.status).toBe("INITIATED");
    await allot();
    expect((await holding())?.units).toBe(20);
  });
});

describe("redemption", () => {
  beforeEach(async () => {
    await invest(1000);
    await invest(2000);
    await allot();
  });

  it("redeems oldest first and pays the current value", async () => {
    app.market.navs = [nav(60)];
    await redeem({ units: 30 });
    expect(await balanceOf(userId)).toBe(8_800);
    expect(await holding()).toMatchObject({ units: 30, investedAmount: 1500 });
    const statuses = (await InvestmentModel.find().sort({ createdAt: 1 })).map((i) => i.status);
    expect(statuses).toEqual(["REDEEMED", "PARTIALLY_REDEEMED"]);
  });

  it("redeems everything that is left after an earlier partial redemption", async () => {
    await redeem({ units: 30 });
    const [listed] = await app.use(RadeemInvestmentUseCase).execute(userId);
    expect(listed).toMatchObject({ totalUnits: 30, totalInvestment: 1500, profit: 0 });
    await redeem();
    expect(await balanceOf(userId)).toBe(10_000);
    expect(await holding()).toMatchObject({ units: 0, status: "CLOSED" });
  });

  it("counts only the redeemed part as cost in the profit summary", async () => {
    app.market.navs = [nav(60)];
    await redeem({ units: 30 });
    expect(await app.use(PortfolioSummaryUseCase).execute(userId)).toMatchObject({
      totalInvestment: 1500,
      currentValue: 1800,
      totalProfit: 300,
      profitAfterSell: 300,
    });
  });

  it("pays exactly what the redeemed parts add up to", async () => {
    app.market.navs = [nav(33.3333)];
    await redeem({ units: 20.5 });
    const parts = await InvestmentModel.find({ redeemedAmount: { $gt: 0 } });
    expect(parts.map((part) => part.redeemedAmount)).toEqual([666.67, 16.67]);
    expect(await balanceOf(userId)).toBe(7_683.34);
  });

  it("redeems by amount and rejects more than is held", async () => {
    await redeem({ amount: 500 });
    expect(await balanceOf(userId)).toBe(7_500);
    await expect(redeem({ units: 51 })).rejects.toThrow();
    expect(await balanceOf(userId)).toBe(7_500);
  });

  it("pays once when everything is redeemed twice at once", async () => {
    await Promise.allSettled([redeem(), redeem(), redeem()]);
    expect(await balanceOf(userId)).toBe(10_000);
  });

  it("shows the fund again when investing after redeeming everything", async () => {
    await redeem();
    await invest(1000);
    await allot();
    expect(await holding()).toMatchObject({ units: 20, status: "ACTIVE" });
  });
});

describe("SIP", () => {
  const createSip = async () => {
    await app.use(SipCreationUseCase).execute(
      {
        schemeCode: "100",
        amount: 500,
        frequency: SipFrequency.MONTHLY,
        startDate: new Date().toISOString(),
        totalInstallments: 2,
        paymentMethod: PaymentMethod.WALLET,
      },
      userId,
      crypto.randomUUID(),
    );
    return String((await SipModel.findOne())?._id);
  };

  it("pays an installment once, schedules the next one and allots its units", async () => {
    const sipId = await createSip();
    const installmentId = String((await SipInstallmentModel.findOne({ sipId }))?._id);
    const execute = () => app.use(ExecuteDueSipUseCase).execute(installmentId);
    await Promise.allSettled([execute(), execute()]);
    expect(await balanceOf(userId)).toBe(9_500);
    expect(await SipInstallmentModel.countDocuments({ status: "SUCCESS" })).toBe(1);
    expect(await SipInstallmentModel.countDocuments({ status: "PENDING" })).toBe(1);
    await allot();
    expect((await holding())?.units).toBe(10);
  });

  it("pays again after it was paused for lack of money, topped up and resumed", async () => {
    const sipId = await createSip();
    const installmentId = String((await SipInstallmentModel.findOne({ sipId }))?._id);
    await WalletModel.updateOne({ userId }, { balance: 0 });
    await app.use(ExecuteDueSipUseCase).execute(installmentId);
    const retry = () => app.use(AnalyzeFailedInstallmentsUseCase).execute();
    for (let i = 0; i < 3; i++) await retry();
    expect((await SipModel.findById(sipId))?.status).toBe("PAUSED");

    await WalletModel.updateOne({ userId }, { balance: 1_000 });
    await app.use(ResumeSipUseCase).execute(userId, sipId);
    await retry();
    expect(await balanceOf(userId)).toBe(500);
    expect((await SipInstallmentModel.findById(installmentId))?.status).toBe("SUCCESS");
  });

  it("can be paused, resumed and cancelled by its owner only", async () => {
    const sipId = await createSip();
    const other = await seedUser(0, "USRB123");
    await expect(app.use(PauseSipUseCase).execute(other, sipId)).rejects.toThrow();
    await app.use(PauseSipUseCase).execute(userId, sipId);
    expect((await SipModel.findById(sipId))?.status).toBe("PAUSED");
    await app.use(ResumeSipUseCase).execute(userId, sipId);
    expect((await SipModel.findById(sipId))?.status).toBe("ACTIVE");
    await expect(app.use(CancelSipUseCase).execute(other, sipId)).rejects.toThrow();
    await app.use(CancelSipUseCase).execute(userId, sipId);
    expect((await SipModel.findById(sipId))?.status).toBe("CANCELLED");
  });
});
