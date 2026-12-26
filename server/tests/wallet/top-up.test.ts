import type { AddToWalletDTO } from "@application/dto/user/add-to-wallet.dto";
import type { ITransactionRepository } from "@application/interfaces/repositories/feature/transaction-repository.interface";
import type { IWalletRepository } from "@application/interfaces/repositories/user/wallet-repository.interface";
import type { IPaymentGateway } from "@application/interfaces/services/payment/payment-gateway.interface";
import { FulfillPaymentUseCase } from "@application/use_cases/payment/fulfill-payment.usecase";
import { ProcessStripePaymentUseCase } from "@application/use_cases/payment/process-payment.usecase";
import { AddToWalletUseCase } from "@application/use_cases/user/wallet/add-to-wallet.usecase";
import { UserWalletUseCase } from "@application/use_cases/user/wallet/user-wallet.usecase";
import { TransactionEntity } from "@domain/entities/transaction/transaction.entity";
import type { WalletEntity } from "@domain/entities/user/wallet.entity";
import { TransactionReferenceType } from "@domain/enum/wallet/transaction-reference-type";
import { TransactionStatus } from "@domain/enum/wallet/transaction-status.enum";
import { TransactionTypes } from "@domain/enum/wallet/transaction-types.enum";
import { WalletStatus } from "@domain/enum/wallet/wallet-status.enum";
import { AddToWalletHanlder } from "@infrastructure/providers/payment/addtowallet-handler";
import { describe, expect, it, vi } from "vitest";
import { fakeSession, InMemoryUsers, makeWallet, USER_ID, WALLET_ID } from "../helpers/fixtures";

const topUp = (overrides: Partial<AddToWalletDTO> = {}): AddToWalletDTO => ({
  userId: USER_ID,
  amount: 500,
  currency: "inr",
  paymentIntentId: "pi_1",
  referenceType: TransactionReferenceType.STRIPE,
  status: TransactionStatus.SUCCESSFUL,
  type: TransactionTypes.ADD_TO_WALLET,
  ...overrides,
});

const setup = ({
  wallet = makeWallet() as WalletEntity | null,
  users = new InMemoryUsers({}),
} = {}) => {
  const session = fakeSession();
  const saved: TransactionEntity[] = [];
  const transactions = {
    findByPaymentId: vi.fn(
      async (id: string) => saved.find((t) => t.paymentIntentId === id) ?? null,
    ),
    createTransaction: vi.fn(async (transaction: TransactionEntity) => {
      saved.push(transaction);
      return transaction;
    }),
    findUserTransactions: vi.fn(async () => saved),
  };
  const state = { wallet };
  const wallets = {
    findOne: vi.fn(async () => state.wallet),
    credit: vi.fn(async (_userId: string, _amount: number, _session: unknown) => {}),
    create: vi.fn(async (created: WalletEntity) => {
      state.wallet = makeWallet({ balance: created.balance });
    }),
  };
  const transactionRepo = transactions as unknown as ITransactionRepository;
  const walletRepo = wallets as unknown as IWalletRepository;
  return {
    session,
    saved,
    transactions,
    wallets,
    users,
    addToWallet: new AddToWalletUseCase(transactionRepo, users.asRepository(), walletRepo),
    viewWallet: new UserWalletUseCase(users.asRepository(), walletRepo, transactionRepo),
  };
};

const expectNothingCredited = ({ wallets, session }: ReturnType<typeof setup>) => {
  expect(wallets.credit).not.toHaveBeenCalled();
  expect(session.commitTransaction).not.toHaveBeenCalled();
  expect(session.abortTransaction).toHaveBeenCalledOnce();
  expect(session.endSession).toHaveBeenCalledOnce();
};

describe("adding money to the wallet", () => {
  it("records the payment and credits it in one transaction", async () => {
    const app = setup();
    await app.addToWallet.execute(topUp());
    expect(app.saved).toHaveLength(1);
    expect(app.saved[0]).toMatchObject({ amount: 500, paymentIntentId: "pi_1", type: "TOPUP" });
    expect(app.wallets.credit).toHaveBeenCalledExactlyOnceWith(USER_ID, 500, app.session);
    expect(app.transactions.createTransaction.mock.calls[0]).toContain(app.session);
    expect(app.session.commitTransaction).toHaveBeenCalledOnce();
  });

  it("credits once when Stripe's webhook and the success page both report a payment", async () => {
    const app = setup();
    await app.addToWallet.execute(topUp());
    await app.addToWallet.execute(topUp());
    expect(app.saved).toHaveLength(1);
    expect(app.wallets.credit).toHaveBeenCalledOnce();
  });

  it("does not credit when the database's unique index catches the duplicate", async () => {
    const app = setup();
    app.transactions.createTransaction.mockRejectedValue(
      Object.assign(new Error("duplicate key"), { code: 11000 }),
    );
    await app.addToWallet.execute(topUp());
    expect(app.wallets.credit).not.toHaveBeenCalled();
  });

  it("records an unfinished payment without crediting it", async () => {
    const app = setup();
    await app.addToWallet.execute(topUp({ status: TransactionStatus.PENDING }));
    expect(app.saved).toHaveLength(1);
    expect(app.wallets.credit).not.toHaveBeenCalled();
  });

  it.each([
    ["an unknown user", { users: new InMemoryUsers() }, {}],
    ["a user without KYC", { users: new InMemoryUsers({ isVerified: false }) }, {}],
    ["a missing wallet", { wallet: null }, {}],
    ["a frozen wallet", { wallet: makeWallet({ status: WalletStatus.FROZEN }) }, {}],
    ["more than ₹100,000 at once", {}, { amount: 100_001 }],
    ["a zero amount", {}, { amount: 0 }],
  ])("rejects %s and rolls back", async (_name, state, payment) => {
    const app = setup(state);
    await expect(app.addToWallet.execute(topUp(payment))).rejects.toThrow(
      "Add to wallet payment process failed",
    );
    expectNothingCredited(app);
  });

  // Current behaviour, worth reviewing: Stripe has already taken the money by now, and
  // checkout does not check the balance first, so the user pays but is never credited.
  it("refuses a paid top-up that would push the balance over ₹100,000", async () => {
    const app = setup({ wallet: makeWallet({ balance: 99_900 }) });
    await expect(app.addToWallet.execute(topUp({ amount: 500 }))).rejects.toThrow();
    expectNothingCredited(app);
  });

  it("rolls back when crediting fails", async () => {
    const app = setup();
    app.wallets.credit.mockRejectedValue(new Error("connection lost"));
    await expect(app.addToWallet.execute(topUp())).rejects.toThrow();
    expect(app.session.commitTransaction).not.toHaveBeenCalled();
    expect(app.session.abortTransaction).toHaveBeenCalledOnce();
  });
});

describe("confirming a Stripe payment", () => {
  const confirm = (app: ReturnType<typeof setup>, intent: Record<string, unknown> = {}) => {
    const gateway = {
      verifyPayment: async () => ({ payment_intent: "pi_1" }),
      PaymentIntent: async () => ({
        id: "pi_1",
        status: "succeeded",
        currency: "inr",
        metadata: { userId: USER_ID, purpose: "TOPUP", amount: "500" },
        ...intent,
      }),
    } as unknown as IPaymentGateway;
    const fulfil = new FulfillPaymentUseCase([new AddToWalletHanlder(app.addToWallet)]);
    return new ProcessStripePaymentUseCase(gateway, fulfil).execute("cs_1");
  };

  it("credits the wallet of the user named in the payment", async () => {
    const app = setup();
    expect(await confirm(app)).toEqual({ success: true, amount: 500, purpose: "TOPUP" });
    expect(app.wallets.credit).toHaveBeenCalledExactlyOnceWith(USER_ID, 500, app.session);
  });

  it.each([
    ["an unpaid checkout", { status: "requires_payment_method" }],
    ["missing payment details", { metadata: {} }],
    ["an unknown purpose", { metadata: { userId: USER_ID, purpose: "OTHER", amount: "500" } }],
  ])("rejects %s", async (_name, intent) => {
    const app = setup();
    await expect(confirm(app, intent)).rejects.toMatchObject({ statusCode: 400 });
    expect(app.wallets.credit).not.toHaveBeenCalled();
  });
});

describe("viewing the wallet", () => {
  it("creates an empty wallet on the first visit and links it to the user", async () => {
    const app = setup({ wallet: null });
    const { data } = await app.viewWallet.execute(USER_ID, {});
    expect(data).toMatchObject({ balance: 0, transactions: [] });
    expect(app.wallets.create).toHaveBeenCalledOnce();
    expect(app.users.rows.get(USER_ID)?.walletId).toBe(WALLET_ID);
  });

  it("shows the balance and hides subscription payments", async () => {
    const app = setup({ wallet: makeWallet({ balance: 750 }) });
    for (const type of [TransactionTypes.ADD_TO_WALLET, TransactionTypes.SUBSCRIPTION]) {
      app.saved.push(TransactionEntity.create({ ...topUp({ type }), userCode: "USRA123" }));
    }
    const { data } = await app.viewWallet.execute(USER_ID, {});
    expect(data.balance).toBe(750);
    expect(data.transactions?.map((t) => t.type)).toEqual(["TOPUP"]);
    expect(app.wallets.create).not.toHaveBeenCalled();
  });

  it("returns 404 for an unknown user", async () => {
    const app = setup({ users: new InMemoryUsers() });
    await expect(app.viewWallet.execute(USER_ID, {})).rejects.toMatchObject({ statusCode: 404 });
  });
});
