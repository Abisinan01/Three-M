import type { IWalletRepository } from "@application/interfaces/repositories/user/wallet-repository.interface";
import { WalletService } from "@application/services/wallet/wallet.service";
import { WalletEntity } from "@domain/entities/user/wallet.entity";
import { CurrencyTypes } from "@domain/enum/users/currency-enum";
import { WalletModel } from "@infrastructure/databases/mongo_db/models/schemas/user/wallet.schema";
import { WalletRepository } from "@infrastructure/databases/repository/user/wallet.repository";
import type { ClientSession } from "mongoose";
import { describe, expect, it, vi } from "vitest";
import { makeWallet, USER_ID, WALLET_ID } from "../helpers/fixtures";

const session = { id: "session" } as unknown as ClientSession;

describe("wallet rules", () => {
  it("starts empty and active", () => {
    const wallet = WalletEntity.create({ userId: USER_ID, currency: CurrencyTypes.INR });
    expect(wallet).toMatchObject({ balance: 0, lockedBalance: 0, status: "ACTIVE" });
  });

  it("credits and debits the balance", () => {
    const wallet = makeWallet({ balance: 1000 });
    wallet.credit(500);
    wallet.debit(1500);
    expect(wallet.balance).toBe(0);
  });

  it.each([0, -1])("rejects a credit or debit of %d", (amount) => {
    const wallet = makeWallet();
    expect(() => wallet.credit(amount)).toThrow("must be positive");
    expect(() => wallet.debit(amount)).toThrow("must be positive");
    expect(wallet.balance).toBe(1000);
  });

  it("never goes below zero", () => {
    const wallet = makeWallet({ balance: 1000 });
    expect(() => wallet.debit(1000.01)).toThrow("Insufficient available balance");
    expect(wallet.balance).toBe(1000);
  });

  it("allows top-ups up to ₹100,000, but always pays out sales and refunds", () => {
    const wallet = makeWallet({ balance: 99_999 });
    expect(wallet.canCredit(1)).toBe(true);
    expect(wallet.canCredit(2)).toBe(false);
    wallet.credit(2);
    expect(wallet.balance).toBe(100_001);
  });

  it("stays exact to the paisa over many small payments", () => {
    const wallet = makeWallet({ balance: 0.1 });
    for (let i = 0; i < 1000; i++) wallet.credit(0.1);
    wallet.debit(0.7);
    expect(wallet.balance).toBe(99.4);
  });

  it("rejects amounts smaller than one paisa", () => {
    expect(() => makeWallet().credit(0.001)).toThrow("must be positive");
  });

  it("does not let locked money be spent", () => {
    const wallet = makeWallet({ balance: 1000 });
    wallet.lock(400);
    expect(wallet.availableBalance).toBe(600);
    expect(() => wallet.debit(601)).toThrow("Insufficient available balance");
    expect(() => wallet.lock(601)).toThrow("Insufficient available balance");
    expect(() => wallet.unlock(401)).toThrow("Insufficient locked balance");
    wallet.unlock(400);
    expect(wallet.availableBalance).toBe(1000);
  });
});

describe("WalletService", () => {
  const setup = () => {
    const update = vi.fn();
    return {
      update,
      service: new WalletService({ update } as unknown as IWalletRepository),
    };
  };

  it("saves the new balance inside the caller's transaction", async () => {
    const { service, update } = setup();
    const wallet = makeWallet({ balance: 1000 });
    await service.debit(wallet, 300, session);
    expect(wallet.balance).toBe(700);
    await service.credit(wallet, 50, session);
    expect(wallet.balance).toBe(750);
    expect(update.mock.calls).toEqual([
      [WALLET_ID, wallet, session],
      [WALLET_ID, wallet, session],
    ]);
  });

  it("saves nothing when the balance is too low", async () => {
    const { service, update } = setup();
    await expect(service.debit(makeWallet({ balance: 10 }), 11, session)).rejects.toThrow(
      "Insufficient",
    );
    expect(update).not.toHaveBeenCalled();
  });
});

// These check the query sent to MongoDB, not MongoDB itself.
describe("WalletRepository", () => {
  it("debits atomically, and only when the balance covers the amount", async () => {
    const query = vi.spyOn(WalletModel, "findOneAndUpdate").mockResolvedValue({} as never);
    await new WalletRepository().debit(USER_ID, 300, session);
    expect(query).toHaveBeenCalledWith(
      { userId: USER_ID, balance: { $gte: 300 } },
      [{ $set: { balance: { $round: [{ $add: ["$balance", -300] }, 2] } } }],
      { session },
    );
  });

  it("fails when no wallet matched the debit", async () => {
    vi.spyOn(WalletModel, "findOneAndUpdate").mockResolvedValue(null);
    await expect(new WalletRepository().debit(USER_ID, 300, session)).rejects.toThrow();
  });

  it("credits atomically", async () => {
    const query = vi.spyOn(WalletModel, "findOneAndUpdate").mockResolvedValue({} as never);
    await new WalletRepository().credit(USER_ID, 300, session);
    expect(query).toHaveBeenCalledWith(
      { userId: USER_ID },
      [{ $set: { balance: { $round: [{ $add: ["$balance", 300] }, 2] } } }],
      { session },
    );
  });
});
