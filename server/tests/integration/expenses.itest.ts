import { AddExpensesUseCase } from "@application/use_cases/expense-tracker/add-expenses.usecase";
import { AddIncomeUseCase } from "@application/use_cases/expense-tracker/add-income.usecase";
import { DeleteExpenseUseCase } from "@application/use_cases/expense-tracker/delete-expense.usecase";
import { ExpenseTrackerUseCase } from "@application/use_cases/expense-tracker/expense-tracker.usecase";
import mongoose from "mongoose";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { clearDatabase, connect, createApp, seedUser } from "./app";

let app: ReturnType<typeof createApp>;
let userId: string;

beforeAll(() => connect("expenses"));
afterAll(() => mongoose.disconnect());
beforeEach(async () => {
  await clearDatabase();
  app = createApp();
  userId = await seedUser(0);
});

it("adds income and expenses, splits the budget 50/30/20 and deletes an expense", async () => {
  const add = (amount: number, type: "NEED" | "WANT") =>
    app
      .use(AddExpensesUseCase)
      .execute({ amount, type, category: "Food", paymentMode: "UPI" } as never, userId);

  await expect(add(10, "NEED")).rejects.toThrow();
  await app.use(AddIncomeUseCase).execute({ amount: 1000, source: "SALARY" }, userId);
  await add(300, "NEED");
  await add(100, "WANT");

  const month = () => app.use(ExpenseTrackerUseCase).execute(userId);
  expect(await month()).toMatchObject({
    income: 1000,
    needsTarget: 500,
    wantsTarget: 300,
    savingsTarget: 200,
    totalSpent: 400,
    currentMonthBalance: 600,
  });

  await app.use(DeleteExpenseUseCase).execute(userId, 0);
  expect((await month()).totalSpent).toBe(100);
});
