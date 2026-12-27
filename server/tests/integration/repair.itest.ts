import { ExecuteDueSipUseCase } from "@application/use_cases/sip/execute-due-sip.usecase";
import { InvestmentModel } from "@infrastructure/databases/mongo_db/models/schemas/mutual-fund/investment.schema";
import { SipModel } from "@infrastructure/databases/mongo_db/models/schemas/mutual-fund/sip.schema";
import { SipInstallmentModel } from "@infrastructure/databases/mongo_db/models/schemas/mutual-fund/sip-intallment.schema";
import { PortfolioModel } from "@infrastructure/databases/mongo_db/models/schemas/portfolio/portfolio.schema";
import { OrderModel } from "@infrastructure/databases/mongo_db/models/schemas/stock/order.schema";
import { repairOldRecords } from "@infrastructure/databases/mongo_db/scripts/repair-old-records";
import mongoose from "mongoose";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { balanceOf, clearDatabase, connect, createApp, seedFund, seedUser } from "./app";

const deployed = new Date("2026-12-01");
const old = new Date("2026-07-01");
const run = (apply: boolean) =>
  repairOldRecords({ before: deployed, reservedSince: new Date("2026-04-26"), apply });

let userId: string;
beforeAll(() => connect("repair"));
afterAll(() => mongoose.disconnect());
beforeEach(async () => {
  await clearDatabase();
  await mongoose.connection.collection("repair_refunds").deleteMany({});
  userId = await seedUser(1_000);
});

const seedOrder = (order: object, createdAt = old, updatedAt = createdAt) =>
  OrderModel.create(
    [
      {
        userId,
        symbol: "TCS",
        side: "BUY",
        orderType: "LIMIT_ORDER",
        quantity: 3,
        price: 33.33,
        status: "CANCELLED",
        createdAt,
        updatedAt,
        ...order,
      },
    ],
    { timestamps: false },
  );

describe("repairing old records", () => {
  it("refunds only cancelled limit buys that lost their money, and only once", async () => {
    await seedOrder({});
    await seedOrder({ side: "SELL" });
    await seedOrder({ orderType: "MARKET_ORDER" });
    await seedOrder({ status: "FILLED" });
    await seedOrder({}, new Date("2026-04-20"));
    await seedOrder({}, old, new Date("2026-12-10"));

    expect(await run(false)).toHaveLength(1);
    expect(await balanceOf(userId)).toBe(1_000);
    await run(true);
    expect(await balanceOf(userId)).toBe(1_099.99);
    expect(await run(true)).toEqual([]);
    expect(await balanceOf(userId)).toBe(1_099.99);
  });

  it("does not mark an order as refunded when the wallet is missing", async () => {
    await seedOrder({ userId: String(new mongoose.Types.ObjectId()) });
    expect((await run(true))[0]).toMatch(/^FAILED/);
    expect(await mongoose.connection.collection("repair_refunds").countDocuments()).toBe(0);
  });

  it("cancels abandoned market orders and shows hidden holdings", async () => {
    const [order] = await seedOrder({ orderType: "MARKET_ORDER", status: "PENDING" });
    const holding = { userId, assetType: "STOCK", avgPrice: 1, investedAmount: 5, status: "CLOSED" };
    const hidden = await PortfolioModel.create({
      ...holding,
      assetId: new mongoose.Types.ObjectId(),
      quantity: 5,
    });
    const sold = await PortfolioModel.create({
      ...holding,
      assetId: new mongoose.Types.ObjectId(),
      quantity: 0,
    });
    await run(true);
    expect((await OrderModel.findById(order.id))?.status).toBe("CANCELLED");
    expect((await PortfolioModel.findById(hidden.id))?.status).toBe("ACTIVE");
    expect((await PortfolioModel.findById(sold.id))?.status).toBe("CLOSED");
  });

  it("restarts a stuck SIP, charging one month and leaving healthy ones alone", async () => {
    await seedFund();
    const seedSip = async (paidUpTo: number) => {
      const sip = await SipModel.create({
        userId,
        schemeCode: "100",
        amount: 100,
        frequency: "MONTHLY",
        startDate: old,
        nextExecutionDate: old,
        totalInstallments: 6,
        executedInstallments: 1,
        status: "ACTIVE",
      });
      for (const installmentNo of [1, 2]) {
        const [installment] = await SipInstallmentModel.create(
          [
            {
              sipId: sip._id,
              userId,
              schemeCode: "100",
              installmentNo,
              executionDate: old,
              amount: 100,
              status: "SUCCESS",
              createdAt: old,
              updatedAt: old,
            },
          ],
          { timestamps: false },
        );
        if (installmentNo > paidUpTo) continue;
        await InvestmentModel.create({
          userId,
          sipInstallmentId: installment._id,
          schemeCode: "100",
          amount: 100,
          status: "ALLOTTED",
          paymentMethod: "WALLET",
          investmentType: "SIP",
        });
      }
      return sip._id;
    };
    const stuck = await seedSip(1);
    await seedSip(2);

    expect(await run(true)).toHaveLength(1);
    const due = await SipInstallmentModel.find({ status: "PENDING" });
    expect(due).toHaveLength(1);
    expect(due[0]).toMatchObject({ sipId: stuck, installmentNo: 2 });

    await createApp().use(ExecuteDueSipUseCase).execute(due[0].id);
    expect(await balanceOf(userId)).toBe(900);
    const next = await SipInstallmentModel.findOne({ sipId: stuck, installmentNo: 3 });
    expect(next?.executionDate.getTime()).toBeGreaterThan(Date.now());
    expect(await run(true)).toEqual([]);
  });
});
