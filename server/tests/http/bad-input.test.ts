import { Expense } from "@domain/entities/expense-tracker/value-objects/expense.vo";
import { UserModel } from "@infrastructure/databases/mongo_db/models/schemas/user/user.schema";
import { errorMiddleware } from "@presentation/express/middlewares/error-middleware";
import { IdProtector } from "@shared/utils/id-protector.util";
import type { Response } from "express";
import { describe, expect, it, vi } from "vitest";

const statusOf = async (work: () => unknown) => {
  let status = 0;
  const res = {
    status: vi.fn((code: number) => {
      status = code;
      return res;
    }),
    json: vi.fn(),
  };
  try {
    await work();
  } catch (error) {
    errorMiddleware(error, {} as never, res as unknown as Response, vi.fn());
  }
  return status;
};

// The client treats a 500 as "server restarting" and retries, so bad input must never cause one.
describe("bad input is a client error", () => {
  it("rejects a malformed database id", async () => {
    expect(await statusOf(() => UserModel.findById("not-an-id").exec())).toBe(400);
  });

  it("rejects a forged admin id", async () => {
    expect(await statusOf(() => IdProtector.decodeId("not-a-token"))).toBe(400);
    expect(IdProtector.decodeId(IdProtector.encodeId("abc"))).toBe("abc");
  });

  it("rejects a negative expense", async () => {
    const expense = { amount: -5, category: "Food", type: "NEED" as never, date: new Date() };
    expect(await statusOf(() => new Expense(expense))).toBe(400);
  });

  it("still reports unexpected failures as a server error", async () => {
    expect(
      await statusOf(() => {
        throw new Error("boom");
      }),
    ).toBe(500);
  });
});
