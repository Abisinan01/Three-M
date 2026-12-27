import type { IAdminRepository } from "@application/interfaces/repositories/admin/admin.repository.interface";
import type { IUserRepository } from "@application/interfaces/repositories/user/user-repository.interface";
import { AdminEntity } from "@domain/entities/admin/admin.entity";
import { SubscriptionPlans } from "@domain/entities/subscription/enums/plans.enum";
import { SubscriptionStatus } from "@domain/entities/subscription/enums/subscription-status.enums";
import { UserEntity } from "@domain/entities/user/user.entity";
import { WalletEntity } from "@domain/entities/user/wallet.entity";
import { AuthProvider } from "@domain/enum/users/auth-provider.enum";
import { CurrencyTypes } from "@domain/enum/users/currency-enum";
import { KycStatusType } from "@domain/enum/users/kyc-status.enum";
import { Role } from "@domain/enum/users/user-role.enum";
import { WalletStatus } from "@domain/enum/wallet/wallet-status.enum";
import mongoose from "mongoose";
import { vi } from "vitest";

export const USER_ID = "64b000000000000000000001";
export const ADMIN_ID = "64b0000000000000000000a1";
export const WALLET_ID = "64b0000000000000000000b1";

type UserProps = Parameters<typeof UserEntity.reconstitute>[0];

const defaultUser = (): UserProps => ({
  id: USER_ID,
  userCode: "USRA123",
  fullName: "Test User",
  email: "user@example.com",
  phone: "9876543210",
  password: "hashed-password",
  role: Role.USER,
  isVerified: true,
  isBlocked: false,
  subscriptionStatus: SubscriptionStatus.INACTIVE,
  subscriptionPlan: SubscriptionPlans.FREE,
  currency: CurrencyTypes.INR,
  kycStatus: KycStatusType.VERIFIED,
  isTwoFactorEnabled: false,
  isAlgoEnabled: false,
  createdAt: new Date("2026-01-01"),
  updatedAt: new Date("2026-01-01"),
  authProvider: AuthProvider.MANUAL,
});

export const makeAdmin = () =>
  AdminEntity.reconstitute({
    id: ADMIN_ID,
    adminCode: "ADM001",
    fullName: "Test Admin",
    email: "admin@example.com",
    password: "hashed-password",
    role: Role.ADMIN,
  });

export const makeWallet = (
  overrides: Partial<Parameters<typeof WalletEntity.fromPersistence>[0]> = {},
) =>
  WalletEntity.fromPersistence({
    id: WALLET_ID,
    userId: USER_ID,
    balance: 1000,
    currency: CurrencyTypes.INR,
    status: WalletStatus.ACTIVE,
    ...overrides,
  });

/** User repository holding rows in memory. Lookups are exact-match, like MongoDB. */
export class InMemoryUsers {
  readonly rows = new Map<string, UserProps>();

  constructor(...users: Partial<UserProps>[]) {
    for (const user of users) {
      const row = { ...defaultUser(), ...user };
      this.rows.set(row.id, row);
    }
  }

  async findById(id: string) {
    const row = this.rows.get(id);
    return row ? UserEntity.reconstitute(row) : null;
  }

  async findByField(field: "email" | "phone", value: string) {
    const row = [...this.rows.values()].find((r) => r[field] === value);
    return row ? UserEntity.reconstitute(row) : null;
  }

  async create(user: UserEntity) {
    const id = `64b0000000000000000001${String(this.rows.size).padStart(2, "0")}`;
    const keys = Object.keys(defaultUser()) as (keyof UserEntity)[];
    const copied = Object.fromEntries(keys.map((key) => [key, user[key]]));
    this.rows.set(id, { ...copied, id } as UserProps);
  }

  async update(id: string, changes: Partial<UserProps>) {
    this.rows.set(id, { ...(this.rows.get(id) as UserProps), ...changes });
    return this.findById(id);
  }

  async updatePassword(id: string, password: string) {
    await this.update(id, { password });
  }

  asRepository() {
    return this as unknown as IUserRepository;
  }
}

/** Admin repository with one admin, matched on whichever fields are queried. */
export const adminRepository = (admin = makeAdmin()) =>
  ({
    findOne: async (query: Partial<AdminEntity>) =>
      (Object.keys(query) as (keyof AdminEntity)[]).every((key) => admin[key] === query[key])
        ? admin
        : null,
  }) as unknown as IAdminRepository;

/** Email service that remembers the last code sent to each address. */
export const fakeEmail = () => {
  const codes = new Map<string, string>();
  return {
    codes,
    sendOtpEmail: vi.fn(async (email: string, otp: string) => {
      codes.set(email, otp);
    }),
  };
};

/** Fast, predictable stand-in for argon2. */
export const fakeHashing = {
  hash: async (password: string) => `hashed-${password}`,
  verify: async (password: string, hash: string) => hash === `hashed-${password}`,
};

/** Replaces MongoDB sessions so transactional use cases run without a database. */
export const fakeSession = () => {
  const session = {
    startTransaction: vi.fn(),
    commitTransaction: vi.fn(async () => {}),
    abortTransaction: vi.fn(async () => {}),
    endSession: vi.fn(async () => {}),
    withTransaction: async (work: () => Promise<unknown>) => {
      try {
        const result = await work();
        await session.commitTransaction();
        return result;
      } catch (error) {
        await session.abortTransaction();
        throw error;
      }
    },
  };
  vi.spyOn(mongoose, "startSession").mockResolvedValue(
    session as unknown as mongoose.ClientSession,
  );
  return session;
};
