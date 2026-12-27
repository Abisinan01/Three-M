import type { CreatePaymentRequest } from "@application/dto/payment/create-payment-req.dto";
import type { IPlanRepository } from "@application/interfaces/repositories/subscriptions/plan-repository.interface";
import type { IWalletRepository } from "@application/interfaces/repositories/user/wallet-repository.interface";
import type { IPaymentGateway } from "@application/interfaces/services/payment/payment-gateway.interface";
import { CreateCheckoutSessionUseCase } from "@application/use_cases/payment/create-checkout-session.usecase";
import { SubscriptionPlans } from "@domain/entities/subscription/enums/plans.enum";
import { PlanEntity } from "@domain/entities/subscription/plan.entity";
import type { WalletEntity } from "@domain/entities/user/wallet.entity";
import { WalletStatus } from "@domain/enum/wallet/wallet-status.enum";
import { describe, expect, it, vi } from "vitest";
import { InMemoryUsers, makeWallet, USER_ID } from "../helpers/fixtures";

const premium = () =>
  PlanEntity.create({
    code: SubscriptionPlans.PREMIUM,
    price: 499,
    durationInDays: 30,
    features: [],
  });
const inactive = () => {
  const plan = premium();
  plan.deactivate();
  return plan;
};

const setup = ({
  wallet = makeWallet() as WalletEntity | null,
  users = new InMemoryUsers({}),
  plan = premium() as PlanEntity | null,
} = {}) => {
  const createCheckoutSession = vi.fn(async (_data: CreatePaymentRequest) => ({ url: "stripe" }));
  const useCase = new CreateCheckoutSessionUseCase(
    { createCheckoutSession } as unknown as IPaymentGateway,
    users.asRepository(),
    { findByUserId: async () => wallet } as unknown as IWalletRepository,
    { findByCode: async () => plan } as unknown as IPlanRepository,
  );
  const checkout = (purpose: string, amount: unknown) =>
    useCase.execute({ userId: USER_ID, purpose, amount: amount as number });
  return { checkout, createCheckoutSession };
};

describe("starting a checkout", () => {
  it("charges the plan price for premium, whatever amount the browser sends", async () => {
    const { checkout, createCheckoutSession } = setup();
    await checkout("SUBSCRIPTION", 1);
    expect(createCheckoutSession).toHaveBeenCalledExactlyOnceWith({
      userId: USER_ID,
      purpose: "SUBSCRIPTION",
      amount: 499,
    });
  });

  it("allows a top-up that exactly reaches the wallet limit", async () => {
    const { checkout, createCheckoutSession } = setup({ wallet: makeWallet({ balance: 60_000 }) });
    await checkout("TOPUP", 40_000);
    expect(createCheckoutSession.mock.calls[0][0].amount).toBe(40_000);
  });

  it.each([
    ["a top-up over the wallet limit", { wallet: makeWallet({ balance: 60_000 }) }, "TOPUP", 50_000],
    ["a numeric string over the limit", { wallet: makeWallet({ balance: 60_000 }) }, "TOPUP", "50000"],
    ["a frozen wallet", { wallet: makeWallet({ status: WalletStatus.FROZEN }) }, "TOPUP", 500],
    ["a missing wallet", { wallet: null }, "TOPUP", 500],
    ["a user without KYC", { users: new InMemoryUsers({ isVerified: false }) }, "TOPUP", 500],
    ["more than ₹100,000", { wallet: makeWallet({ balance: 0 }) }, "TOPUP", 100_001],
    ["a zero amount", {}, "TOPUP", 0],
    ["an amount that is not a number", {}, "TOPUP", "abc"],
    ["an unavailable plan", { plan: inactive() }, "SUBSCRIPTION", 499],
    ["a missing plan", { plan: null }, "SUBSCRIPTION", 499],
    ["an unknown purpose", {}, "INVEST", 500],
  ])("rejects %s before any money is taken", async (_name, state, purpose, amount) => {
    const { checkout, createCheckoutSession } = setup(state);
    await expect(checkout(purpose, amount)).rejects.toThrow();
    expect(createCheckoutSession).not.toHaveBeenCalled();
  });
});
