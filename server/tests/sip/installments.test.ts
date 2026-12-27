import { AnalyzeFailedInstallmentsUseCase } from "@application/use_cases/sip/analyze-failed-installments.usecase";
import { ExecuteDueSipUseCase } from "@application/use_cases/sip/execute-due-sip.usecase";
import { SipEntity } from "@domain/entities/mutual-fund/sip.entity";
import { SipInstallmentEntity } from "@domain/entities/mutual-fund/sip-intallment.entity";
import { SipFrequency, SipStatus } from "@domain/enum/funds/sip.enums";
import { SipInstallmentStatus } from "@domain/enum/funds/sip-intallment-status";
import { SipInstallmentModel } from "@infrastructure/databases/mongo_db/models/schemas/mutual-fund/sip-intallment.schema";
import { SipInstallmentRepository } from "@infrastructure/databases/repository/mutual-fund/sip-intallment.repository";
import type { ClientSession } from "mongoose";
import { describe, expect, it, vi } from "vitest";
import { fakeSession, InMemoryUsers, makeWallet, USER_ID } from "../helpers/fixtures";

const SIP_ID = "64b0000000000000000000c1";
const INSTALLMENT_ID = "64b0000000000000000000d1";

const setup = ({ status = SipInstallmentStatus.PENDING, balance = 1000 } = {}) => {
  const session = fakeSession();
  const sip = SipEntity.fromPersistence({
    id: SIP_ID,
    userId: USER_ID,
    schemeCode: "100",
    amount: 500,
    frequency: SipFrequency.MONTHLY,
    startDate: new Date("2026-01-01"),
    nextExecutionDate: new Date("2026-01-01"),
    totalInstallments: 12,
    executedInstallments: 0,
    status: SipStatus.ACTIVE,
    failureReason: "",
    createdAt: new Date("2026-01-01"),
  });
  const installment = SipInstallmentEntity.fromPersistence({
    id: INSTALLMENT_ID,
    sipId: SIP_ID,
    userId: USER_ID,
    schemeCode: "100",
    installmentNo: 1,
    executionDate: new Date("2026-01-01"),
    amount: 500,
    status,
    createdAt: new Date("2026-01-01"),
  });
  const installments = {
    findById: vi.fn(async () => installment),
    findFailedInstallmentsForRetry: vi.fn(async () => [installment]),
    markSuccess: vi.fn(async (..._args: unknown[]) => {}),
    markFailed: vi.fn(async (..._args: unknown[]) => {}),
    updateFailedRetry: vi.fn(async (..._args: unknown[]) => {}),
    create: vi.fn(async (_next: SipInstallmentEntity, _session: unknown) => {}),
  };
  const sips = {
    findById: vi.fn(async (..._args: unknown[]) => sip),
    update: vi.fn(async (_id: string, _sip: SipEntity, _session: unknown) => sip),
  };
  const investments = {
    createInvestment: vi.fn(async (..._args: unknown[]) => ({ id: "investment-1" })),
  };
  const wallets = { findByUserId: vi.fn(async (..._args: unknown[]) => makeWallet({ balance })) };
  const notify = { execute: vi.fn(async () => {}) };
  const transactions = {
    createSipTransaction: vi.fn(async (..._args: unknown[]) => ({})),
    markSuccess: vi.fn(async (..._args: unknown[]) => {}),
  };
  const walletService = { debit: vi.fn(async (..._args: unknown[]) => {}) };

  const byType: Record<string, unknown> = {
    _sipInstallmentRepository: installments,
    _sipRepository: sips,
    _investmentRepository: investments,
    _mutualfundRepo: { findBySchemeCode: async () => ({ id: "fund-1", schemeName: "Test Fund" }) },
    _userRepository: new InMemoryUsers({}),
    _walletRepository: wallets,
    _createNotificationUseCase: notify,
    _transactionService: transactions,
    _walletService: walletService,
  };
  // Dependencies are set by name because the two use cases take them in different orders.
  const build = <T extends object>(type: { prototype: T }): T =>
    Object.assign(Object.create(type.prototype), byType);

  return {
    session,
    installments,
    sips,
    investments,
    wallets,
    notify,
    transactions,
    walletService,
    runDue: () => build(ExecuteDueSipUseCase).execute(INSTALLMENT_ID),
    runRetry: () => build(AnalyzeFailedInstallmentsUseCase).execute(),
  };
};

describe.each([
  ["a due installment", "runDue", SipInstallmentStatus.PENDING],
  ["a retried installment", "runRetry", SipInstallmentStatus.FAILED],
] as const)("paying %s", (_name, run, status) => {
  it("does every read and write of the payment in one transaction", async () => {
    const app = setup({ status });
    await app[run]();
    for (const step of [
      app.sips.findById,
      app.wallets.findByUserId,
      app.transactions.createSipTransaction,
      app.walletService.debit,
      app.investments.createInvestment,
      app.sips.update,
      app.installments.markSuccess,
      app.installments.create,
      app.transactions.markSuccess,
    ]) {
      expect(step).toHaveBeenCalledOnce();
      expect(step.mock.calls[0]).toContain(app.session);
    }
    expect(app.session.commitTransaction).toHaveBeenCalledOnce();
  });

  it("links the investment and schedules installment 2", async () => {
    const app = setup({ status });
    await app[run]();
    expect(app.installments.markSuccess).toHaveBeenCalledWith(
      INSTALLMENT_ID,
      "investment-1",
      app.session,
    );
    expect(app.installments.create.mock.calls[0][0].installmentNo).toBe(2);
  });

  it("does not announce a payment that was rolled back", async () => {
    const app = setup({ status });
    app.session.commitTransaction.mockRejectedValue(new Error("write conflict"));
    await app[run]();
    expect(app.session.abortTransaction).toHaveBeenCalledOnce();
    expect(app.notify.execute).not.toHaveBeenCalled();
  });

  it("keeps the payment when the notification fails", async () => {
    const app = setup({ status });
    app.notify.execute.mockRejectedValue(new Error("socket down"));
    await app[run]();
    expect(app.session.commitTransaction).toHaveBeenCalledOnce();
    expect(app.session.abortTransaction).not.toHaveBeenCalled();
    expect(app.installments.markFailed).not.toHaveBeenCalled();
  });

  it("does not charge a wallet with too little money", async () => {
    const app = setup({ status, balance: 100 });
    await app[run]();
    expect(app.walletService.debit).not.toHaveBeenCalled();
    expect(app.installments.markSuccess).not.toHaveBeenCalled();
  });
});

describe("an installment that is already paid", () => {
  it("is skipped when its job runs again", async () => {
    const app = setup({ status: SipInstallmentStatus.SUCCESS });
    await app.runDue();
    expect(app.walletService.debit).not.toHaveBeenCalled();
  });

  it("cannot be marked paid twice or marked failed", async () => {
    const session = {} as ClientSession;
    const update = vi
      .spyOn(SipInstallmentModel, "findOneAndUpdate")
      .mockResolvedValue(null as never);
    const repository = new SipInstallmentRepository();
    await expect(
      repository.markSuccess(INSTALLMENT_ID, "investment-1", session),
    ).rejects.toMatchObject({ statusCode: 409 });
    await repository.markFailed(INSTALLMENT_ID, "late error");
    expect(update.mock.calls[0][2]).toEqual({ session });
    for (const [filter] of update.mock.calls) {
      expect(filter).toMatchObject({ status: { $ne: SipInstallmentStatus.SUCCESS } });
    }
  });
});
