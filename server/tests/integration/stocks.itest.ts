import { ConfirmBuySignalUseCase } from "@application/use_cases/algo-trading/confirm-buy-signal.usecase";
import { ConfirmSellSignalUseCase } from "@application/use_cases/algo-trading/confirm-sell-signal.usecase";
import { ConfirmBotBuyOrderUseCase } from "@application/use_cases/ai-chatbot/trade-agent/confirm-bot-buy-order-usecase";
import { CancelLimitOrderUseCase } from "@application/use_cases/stock/cancel-limit-order.usecase";
import { ExecuteLimitBuyOrderUseCase } from "@application/use_cases/stock/execute-limit-buy-order.usecase";
import { ExecuteLimitSellOrderUseCase } from "@application/use_cases/stock/execute-limit-sell-order.usecase";
import { ExecuteMarketBuyOrderUseCase } from "@application/use_cases/stock/execute-market-buy-order.usecase";
import { ExecuteMarketSellOrderUseCase } from "@application/use_cases/stock/execute-market-sell-order.usecase";
import { ExecuteSlTpUseCase } from "@application/use_cases/stock/execute-sl-tp.usecase";
import { LimitBuyOrderUseCase } from "@application/use_cases/stock/limit-buy-order.usecase";
import { LimitSellOrderUseCase } from "@application/use_cases/stock/limit-sell-order.usecase";
import { MarketBuyOrderUseCase } from "@application/use_cases/stock/market-buy-order.usecase";
import { MarketSellOrderUseCase } from "@application/use_cases/stock/market-sell-order.usecase";
import { PortfolioSummaryUseCase } from "@application/use_cases/portfolio/portfolio-summary.usecase";
import { ProcessOrderJobUseCase } from "@application/use_cases/stock/process-order-job.usecase";
import { OrderType } from "@domain/entities/stock/enum/order-type.enum";
import { AlgoSignalModel } from "@infrastructure/databases/mongo_db/models/schemas/algo-trading/algo-signal.schema";
import { AlgoStrategyConfigModel } from "@infrastructure/databases/mongo_db/models/schemas/algo-trading/algo-strategy-config.schema";
import { PortfolioModel } from "@infrastructure/databases/mongo_db/models/schemas/portfolio/portfolio.schema";
import { OrderModel } from "@infrastructure/databases/mongo_db/models/schemas/stock/order.schema";
import { TradeModel } from "@infrastructure/databases/mongo_db/models/schemas/stock/trade.schema";
import { TransactionModel } from "@infrastructure/databases/mongo_db/models/schemas/transaction/transaction.schema";
import mongoose from "mongoose";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { balanceOf, clearDatabase, connect, createApp, seedStock, seedUser } from "./app";

vi.mock("@shared/utils/market/market-time", () => ({ isIndianMarketOpen: () => true }));

let app: ReturnType<typeof createApp>;
let userId: string;

beforeAll(() => connect("stocks"));
afterAll(() => mongoose.disconnect());
beforeEach(async () => {
  await clearDatabase();
  app = createApp();
  userId = await seedUser(10_000);
  await seedStock();
});

const holding = () => PortfolioModel.findOne({ userId }).lean();
const order = (id: string) => OrderModel.findById(id).lean();
const pendingOrder = async () => String((await OrderModel.findOne({ status: "PENDING" }))?._id);
const market = (quantity: number, extra = {}) => ({
  symbol: "TCS",
  quantity,
  orderType: OrderType.MARKET_ORDER,
  ...extra,
});
const limit = (quantity: number, price: number) => ({
  symbol: "TCS",
  quantity,
  price,
  orderType: OrderType.LIMIT_ORDER,
});

const buy = async (quantity: number, extra = {}) => {
  await app.use(MarketBuyOrderUseCase).execute(market(quantity, extra), userId);
  const id = app.lastQueued();
  await app.use(ExecuteMarketBuyOrderUseCase).execute(id);
  return id;
};
const sell = async (quantity: number) => {
  await app.use(MarketSellOrderUseCase).execute(market(quantity), userId);
  const id = app.lastQueued();
  await app.use(ExecuteMarketSellOrderUseCase).execute(id);
  return id;
};

describe("market orders", () => {
  it("buys: takes the money, adds the shares and records the trade", async () => {
    const id = await buy(10);
    expect(await balanceOf(userId)).toBe(9_000);
    expect(await holding()).toMatchObject({ quantity: 10, avgPrice: 100, investedAmount: 1000 });
    expect(await order(id)).toMatchObject({ status: "FILLED", filledQty: 10, executedPrice: 100 });
    expect(await TradeModel.countDocuments({ side: "BUY" })).toBe(1);
    expect(await TransactionModel.findOne()).toMatchObject({ amount: 1000, status: "SUCCESSFUL" });
  });

  it("averages the price over two buys", async () => {
    await buy(10);
    app.market.price = 200;
    await buy(10);
    expect(await holding()).toMatchObject({ quantity: 20, avgPrice: 150, investedAmount: 3000 });
  });

  it("sells part of a holding and records the profit and the price per share", async () => {
    await buy(10);
    app.market.price = 120;
    const id = await sell(4);
    expect(await balanceOf(userId)).toBe(9_480);
    expect(await holding()).toMatchObject({ quantity: 6, avgPrice: 100, investedAmount: 600 });
    expect(await TradeModel.findOne({ side: "SELL" })).toMatchObject({ profit: 80, price: 120 });
    expect((await order(id))?.executedPrice).toBe(120);
  });

  it("stays exact to the paisa for prices with odd decimals", async () => {
    app.market.price = 33.333;
    await buy(7); // 233.331
    app.market.price = 0.1;
    await buy(3); // 0.30000000000000004
    expect(await balanceOf(userId)).toBe(9_766.37);
    expect(await holding()).toMatchObject({ quantity: 10, investedAmount: 233.63 });
    app.market.price = 33.333;
    await sell(10); // 333.33
    expect(await balanceOf(userId)).toBe(10_099.7);
  });

  it("shows a holding again when it is bought back after selling everything", async () => {
    await buy(10);
    await sell(10);
    expect(await holding()).toMatchObject({ quantity: 0, status: "CLOSED" });
    await buy(5);
    expect(await holding()).toMatchObject({ quantity: 5, status: "ACTIVE" });
  });

  it("rejects a buy that costs more than the wallet and a sell of shares not held", async () => {
    await expect(buy(101)).rejects.toThrow();
    await expect(sell(1)).rejects.toThrow();
    expect(await balanceOf(userId)).toBe(10_000);
  });

  it("takes nothing when the price rises above the wallet before execution", async () => {
    await app.use(MarketBuyOrderUseCase).execute(market(90), userId);
    app.market.price = 200;
    await expect(app.use(ExecuteMarketBuyOrderUseCase).execute(app.lastQueued())).rejects.toThrow();
    expect(await balanceOf(userId)).toBe(10_000);
    expect(await holding()).toBeNull();
    expect(await TransactionModel.countDocuments()).toBe(0);
  });

  it("fails, so the queue retries, when there is no live price", async () => {
    await app.use(MarketBuyOrderUseCase).execute(market(1), userId);
    app.market.price = undefined;
    await expect(app.use(ExecuteMarketBuyOrderUseCase).execute(app.lastQueued())).rejects.toThrow();
  });

  it("is cancelled only when the last attempt fails", async () => {
    await app.use(MarketBuyOrderUseCase).execute(market(1), userId);
    const id = app.lastQueued();
    app.market.price = undefined;
    const attempt = (last: boolean) =>
      app.use(ProcessOrderJobUseCase).execute("execute-market-order", id, last);
    await expect(attempt(false)).rejects.toThrow();
    expect((await order(id))?.status).toBe("PENDING");
    await expect(attempt(true)).rejects.toThrow();
    expect((await order(id))?.status).toBe("CANCELLED");
    expect(await balanceOf(userId)).toBe(10_000);
  });

  it("still shows the realised profit after everything is sold", async () => {
    await buy(10);
    app.market.price = 120;
    await sell(10);
    expect(await app.use(PortfolioSummaryUseCase).execute(userId)).toMatchObject({
      totalCount: 0,
      currentValue: 0,
      profitAfterSell: 200,
      totalReturns: 200,
    });
  });

  it("fills two different orders for one user at once", async () => {
    const ids: string[] = [];
    for (let i = 0; i < 2; i++) {
      await app.use(MarketBuyOrderUseCase).execute(market(10), userId);
      ids.push(app.lastQueued());
    }
    await Promise.all(ids.map((id) => app.use(ExecuteMarketBuyOrderUseCase).execute(id)));
    expect(await balanceOf(userId)).toBe(8_000);
    expect((await holding())?.quantity).toBe(20);
  });

  it("never takes the balance below zero when two orders run at once", async () => {
    const ids: string[] = [];
    for (let i = 0; i < 2; i++) {
      await app.use(MarketBuyOrderUseCase).execute(market(60), userId);
      ids.push(app.lastQueued());
    }
    await Promise.allSettled(ids.map((id) => app.use(ExecuteMarketBuyOrderUseCase).execute(id)));
    expect(await balanceOf(userId)).toBe(4_000);
    expect((await holding())?.quantity).toBe(60);
  });

  it("charges once when the same order is executed twice at once", async () => {
    await app.use(MarketBuyOrderUseCase).execute(market(10), userId);
    const id = app.lastQueued();
    await Promise.allSettled(
      [1, 2, 3].map(() => app.use(ExecuteMarketBuyOrderUseCase).execute(id)),
    );
    expect(await balanceOf(userId)).toBe(9_000);
    expect(await TradeModel.countDocuments()).toBe(1);
  });
});

describe("wallet limit", () => {
  it("still allows a sale when the wallet is full", async () => {
    const rich = await seedUser(100_000, "USRC123");
    userId = rich;
    await buy(10);
    app.market.price = 500;
    await sell(10);
    expect(await balanceOf(rich)).toBe(104_000);
  });
});

describe("limit orders", () => {
  it("reserves the money, waits for the price, then refunds the difference", async () => {
    await app.use(LimitBuyOrderUseCase).execute(limit(10, 90), userId);
    expect(await balanceOf(userId)).toBe(9_000);

    const id = await pendingOrder();
    await app.use(ExecuteLimitBuyOrderUseCase).execute(id);
    expect((await order(id))?.status).toBe("PENDING");

    app.market.price = 85;
    await app.use(ExecuteLimitBuyOrderUseCase).execute(id);
    expect(await balanceOf(userId)).toBe(9_150);
    expect(await order(id)).toMatchObject({ status: "FILLED", executedPrice: 85 });
    expect(await holding()).toMatchObject({ quantity: 10, investedAmount: 850 });
  });

  it("returns the reserved money when a buy is cancelled", async () => {
    await app.use(LimitBuyOrderUseCase).execute(limit(10, 90), userId);
    const id = await pendingOrder();
    await app.use(CancelLimitOrderUseCase).execute(id, userId);
    expect((await order(id))?.status).toBe("CANCELLED");
    expect(await balanceOf(userId)).toBe(10_000);
    await expect(app.use(CancelLimitOrderUseCase).execute(id, userId)).rejects.toThrow();
    expect(await balanceOf(userId)).toBe(10_000);
  });

  it("pays nothing back for a cancelled market order, which reserved nothing", async () => {
    await app.use(MarketBuyOrderUseCase).execute(market(10), userId);
    await app.use(CancelLimitOrderUseCase).execute(app.lastQueued(), userId);
    expect(await balanceOf(userId)).toBe(10_000);
  });

  it("does not let another user cancel an order", async () => {
    await app.use(LimitBuyOrderUseCase).execute(limit(1, 90), userId);
    const other = await seedUser(0, "USRB123");
    await expect(
      app.use(CancelLimitOrderUseCase).execute(await pendingOrder(), other),
    ).rejects.toThrow();
  });

  it("either cancels or fills, never both, when they happen together", async () => {
    await app.use(LimitBuyOrderUseCase).execute(limit(10, 90), userId);
    const id = await pendingOrder();
    app.market.price = 90;
    await Promise.allSettled([
      app.use(ExecuteLimitBuyOrderUseCase).execute(id),
      app.use(CancelLimitOrderUseCase).execute(id, userId),
    ]);
    const status = (await order(id))?.status;
    expect(await balanceOf(userId)).toBe(status === "FILLED" ? 9_100 : 10_000);
    expect(await TradeModel.countDocuments()).toBe(status === "FILLED" ? 1 : 0);
  });

  it("sells when the price reaches the limit, recording the price per share", async () => {
    await buy(10);
    await app.use(LimitSellOrderUseCase).execute(limit(10, 110), userId);
    const id = await pendingOrder();
    await app.use(ExecuteLimitSellOrderUseCase).execute(id);
    expect((await order(id))?.status).toBe("PENDING");
    app.market.price = 115;
    await app.use(ExecuteLimitSellOrderUseCase).execute(id);
    expect(await balanceOf(userId)).toBe(10_150);
    expect(await order(id)).toMatchObject({ status: "FILLED", executedPrice: 115 });
    expect((await holding())?.status).toBe("CLOSED");
  });
});

describe("stop loss", () => {
  it("sells once when the price falls to the stop loss", async () => {
    const id = await buy(10, { stopLoss: 95 });
    await app.use(ExecuteSlTpUseCase).execute(id);
    expect(await OrderModel.countDocuments({ side: "SELL" })).toBe(0);

    app.market.price = 94;
    await app.use(ExecuteSlTpUseCase).execute(id);
    await app.use(ExecuteMarketSellOrderUseCase).execute(app.lastQueued());
    await app.use(ExecuteSlTpUseCase).execute(id);
    expect(await OrderModel.countDocuments({ side: "SELL" })).toBe(1);
    expect(await balanceOf(userId)).toBe(9_940);
    expect(await order(id)).toMatchObject({ status: "FILLED", quantity: 10, stopLoss: null });
  });
});

describe("algo and chatbot trades", () => {
  const signal = async (action: "BUY" | "SELL", owner = userId) => {
    const created = await AlgoSignalModel.create({
      userId: owner,
      symbol: "TCS",
      strategyName: "RSI",
      action,
      price: 100,
      reason: "test",
      status: "PENDING",
      expiresAt: new Date(Date.now() + 60_000),
    });
    return { userId, signalId: String(created._id), symbol: "TCS", action, quantity: 1 };
  };
  beforeEach(() => AlgoStrategyConfigModel.create({ strategyName: "RSI", riskAmount: 1000 }));

  it("buys once per signal", async () => {
    const buySignal = await signal("BUY");
    await app.use(ConfirmBuySignalUseCase).execute(buySignal);
    await expect(app.use(ConfirmBuySignalUseCase).execute(buySignal)).rejects.toThrow();
    expect(await balanceOf(userId)).toBe(9_000);
    expect(await OrderModel.findOne()).toMatchObject({ filledQty: 10, executedPrice: 100 });
  });

  it("sells once per signal", async () => {
    await buy(20);
    const sellSignal = await signal("SELL");
    await app.use(ConfirmSellSignalUseCase).execute(sellSignal);
    await expect(app.use(ConfirmSellSignalUseCase).execute(sellSignal)).rejects.toThrow();
    expect(await balanceOf(userId)).toBe(9_000);
    expect(await OrderModel.findOne({ side: "SELL" })).toMatchObject({ executedPrice: 100 });
  });

  it("rejects a signal that belongs to someone else", async () => {
    await buy(20);
    const other = await seedUser(0, "USRB123");
    await expect(
      app.use(ConfirmBuySignalUseCase).execute(await signal("BUY", other)),
    ).rejects.toThrow();
    await expect(
      app.use(ConfirmSellSignalUseCase).execute(await signal("SELL", other)),
    ).rejects.toThrow();
  });

  it("buys from the chatbot", async () => {
    await app
      .use(ConfirmBotBuyOrderUseCase)
      .execute({ userId, symbol: "TCS", quantity: 5 } as never);
    expect(await balanceOf(userId)).toBe(9_500);
    expect(await holding()).toMatchObject({ quantity: 5, investedAmount: 500 });
    expect(await OrderModel.findOne()).toMatchObject({ executedPrice: 100 });
  });
});
