import type { ICacheProvider } from "@application/interfaces/services/externals/redis-cache.provider.interface";
import { IdempotencyService } from "@application/services/idempotency/idempotency-check.service";
import { InvestmentValidationService } from "@application/services/mutual-fund/investment-validation.service";
import { PortfolioService } from "@application/services/portfolio/portfolio.service";
import { StockValidationService } from "@application/services/stock/stock-validation.service";
import { TransactionService } from "@application/services/transaction/transaction.service";
import { WalletService } from "@application/services/wallet/wallet.service";
import { CreateNotificationUseCase } from "@application/use_cases/notification/create-notification.usecase";
import { ExecuteLimitBuyOrderUseCase } from "@application/use_cases/stock/execute-limit-buy-order.usecase";
import { ExecuteLimitSellOrderUseCase } from "@application/use_cases/stock/execute-limit-sell-order.usecase";
import { ExecuteMarketBuyOrderUseCase } from "@application/use_cases/stock/execute-market-buy-order.usecase";
import { ExecuteMarketSellOrderUseCase } from "@application/use_cases/stock/execute-market-sell-order.usecase";
import { MarketSellOrderUseCase } from "@application/use_cases/stock/market-sell-order.usecase";
import { FundCategory } from "@domain/enum/funds/fund-category.enum";
import { RiskLevel } from "@domain/enum/funds/fund-risk-level.enum";
import { SubCategory } from "@domain/enum/funds/fund-sub-category.enum";
import { CurrencyTypes } from "@domain/enum/users/currency-enum";
import { KycStatusType } from "@domain/enum/users/kyc-status.enum";
import { MutualFundModel } from "@infrastructure/databases/mongo_db/models/schemas/mutual-fund/mutual-fund.schema";
import { StockModel } from "@infrastructure/databases/mongo_db/models/schemas/stock/stock.schema";
import { UserModel } from "@infrastructure/databases/mongo_db/models/schemas/user/user.schema";
import { WalletModel } from "@infrastructure/databases/mongo_db/models/schemas/user/wallet.schema";
import { AlgoSignalRepository } from "@infrastructure/databases/repository/algo-trading/algo-signal.repository";
import { AlgoStrategyConfigRepository } from "@infrastructure/databases/repository/algo-trading/algo-strategy-config.repository";
import { ExpenseTrackerRepository } from "@infrastructure/databases/repository/expense-tracker/expense-tracker.repository";
import { InvestmentRepository } from "@infrastructure/databases/repository/mutual-fund/investment.repository";
import { MutualFundRepository } from "@infrastructure/databases/repository/mutual-fund/mutual-fund.repostiory";
import { SipRepository } from "@infrastructure/databases/repository/mutual-fund/sip.repository";
import { SipInstallmentRepository } from "@infrastructure/databases/repository/mutual-fund/sip-intallment.repository";
import { NotificationRepository } from "@infrastructure/databases/repository/notification/notification.repository";
import { PortfolioRepository } from "@infrastructure/databases/repository/portfolio/portfolio.repository";
import { OrderRepository } from "@infrastructure/databases/repository/stock/order.repository";
import { StockRepository } from "@infrastructure/databases/repository/stock/stock.repository";
import { TradeRepository } from "@infrastructure/databases/repository/stock/trade.repository";
import { PlanRepository } from "@infrastructure/databases/repository/subscription/plan.repository";
import { SubscriptionRepository } from "@infrastructure/databases/repository/subscription/subscription.repository";
import { TransactionRepository } from "@infrastructure/databases/repository/transaction/transaction.repository";
import { UserRepository } from "@infrastructure/databases/repository/user/user.repository";
import { WalletRepository } from "@infrastructure/databases/repository/user/wallet.repository";
import { ADMIN_TYPES } from "@infrastructure/inversify_di/features/admin/admin.types";
import { AI_SYSTEM_TYPES } from "@infrastructure/inversify_di/features/ai-system/ai-system.type";
import { EXPENSE_TRACKER_TYPE } from "@infrastructure/inversify_di/features/expense-tracker/expense-tracker.type";
import { EXTERNAL_TYPES } from "@infrastructure/inversify_di/features/external/external.types";
import { MUTUAL_FUND_TYPES } from "@infrastructure/inversify_di/features/mutual-fund/mutual-fund.types";
import { NOTIFICATION_TYEPS } from "@infrastructure/inversify_di/features/notification/notification.type";
import { PORTFOLIO_TYPES } from "@infrastructure/inversify_di/features/portfolio/portfolio.types";
import { SIP_TYPES } from "@infrastructure/inversify_di/features/sip/sip.types";
import { STOCK_TYPES } from "@infrastructure/inversify_di/features/stock/stock.types";
import { SUBSCRIPTION_TYPES } from "@infrastructure/inversify_di/features/subscription/subscription.types";
import { USER_TYPES } from "@infrastructure/inversify_di/features/user/user.types";
import { Container, type Newable } from "inversify";
import mongoose from "mongoose";
import { vi } from "vitest";

/** Date such as "2026-01-31" in India, `offset` days from today. */
export const dayInIndia = (offset = 0) =>
  new Date(Date.now() + offset * 86_400_000).toLocaleDateString("en-CA", {
    timeZone: "Asia/Kolkata",
  });

/** Real use cases, services and repositories. Only outside services are replaced. */
export const createApp = () => {
  /** Change these to move the market. */
  const market = {
    price: 100 as number | undefined,
    /** Newest first, like the real provider. */
    navs: [{ schemeCode: "100", nav: 50, navDate: dayInIndia() }],
  };
  const queue = vi.fn(async (_orderId: string) => {});

  const store = new Map<string, string>();
  const cache: Partial<ICacheProvider> = {
    get: async (key) => store.get(key) ?? null,
    setNX: async (key, value) => {
      if (store.has(key)) return false;
      store.set(key, value);
      return true;
    },
  };

  const container = new Container();
  const classes: [symbol, Newable<unknown>][] = [
    [USER_TYPES.UserRepository, UserRepository],
    [USER_TYPES.WalletRepository, WalletRepository],
    [USER_TYPES.TransactionRepository, TransactionRepository],
    [USER_TYPES.WalletService, WalletService],
    [USER_TYPES.TransactionService, TransactionService],
    [STOCK_TYPES.StockRepository, StockRepository],
    [STOCK_TYPES.OrderRepository, OrderRepository],
    [STOCK_TYPES.TradeRepository, TradeRepository],
    [STOCK_TYPES.AlgoSignalRepository, AlgoSignalRepository],
    [STOCK_TYPES.AlgoStrategyConfigRepository, AlgoStrategyConfigRepository],
    [STOCK_TYPES.StockValidationService, StockValidationService],
    [STOCK_TYPES.MarketSellOrderUseCase, MarketSellOrderUseCase],
    [PORTFOLIO_TYPES.PortfolioRepository, PortfolioRepository],
    [PORTFOLIO_TYPES.PortfolioService, PortfolioService],
    [MUTUAL_FUND_TYPES.MutualFundRepository, MutualFundRepository],
    [MUTUAL_FUND_TYPES.InvestmentRepository, InvestmentRepository],
    [MUTUAL_FUND_TYPES.InvestmentValidationService, InvestmentValidationService],
    [SIP_TYPES.SipRepository, SipRepository],
    [SIP_TYPES.SipInstallmentRepository, SipInstallmentRepository],
    [SUBSCRIPTION_TYPES.PlanRepository, PlanRepository],
    [SUBSCRIPTION_TYPES.SubscriptionRepository, SubscriptionRepository],
    [EXPENSE_TRACKER_TYPE.ExpenseTrackerRepository, ExpenseTrackerRepository],
    [EXTERNAL_TYPES.IdempotencyService, IdempotencyService],
    [NOTIFICATION_TYEPS.NotificationRepository, NotificationRepository],
    [NOTIFICATION_TYEPS.CreateNotificationUseCase, CreateNotificationUseCase],
    [STOCK_TYPES.ExecuteMarketBuyOrderUseCase, ExecuteMarketBuyOrderUseCase],
    [STOCK_TYPES.ExecuteMarketSellOrderUseCase, ExecuteMarketSellOrderUseCase],
    [STOCK_TYPES.ExecuteLimitBuyOrderUseCase, ExecuteLimitBuyOrderUseCase],
    [STOCK_TYPES.ExecuteLimitSellOrderUseCase, ExecuteLimitSellOrderUseCase],
  ];
  for (const [id, type] of classes) container.bind(id).to(type);

  const fakes: [symbol, unknown][] = [
    [
      STOCK_TYPES.MarketDataProvider,
      { getLatestQuote: async () => (market.price ? { price: market.price } : null) },
    ],
    [
      MUTUAL_FUND_TYPES.NavUpdateProvider,
      { fetchNavHistories: async () => market.navs },
    ],
    [
      MUTUAL_FUND_TYPES.MutualFundNavService,
      { getLatestNav: async () => market.navs[0] },
    ],
    [STOCK_TYPES.OrderQueue, { addMarketOrderJob: queue, addLimitOrderJob: queue }],
    [SUBSCRIPTION_TYPES.FeatureAccessService, { hasAccess: async () => true }],
    [
      ADMIN_TYPES.JobLoggerService,
      { start: async () => ({}), complete: async () => {}, fail: async () => {} },
    ],
    [NOTIFICATION_TYEPS.NotificationService, { send: () => {} }],
    [AI_SYSTEM_TYPES.ChatHistoryService, { addMessage: async () => {}, saveMessage: async () => {} }],
    [EXTERNAL_TYPES.RedisCacheProvider, { ...cache, set: async () => {} }],
  ];
  for (const [id, value] of fakes) container.bind(id).toConstantValue(value);

  return {
    market,
    /** Id of the most recently queued order. */
    lastQueued: () => queue.mock.lastCall?.[0] as string,
    use: <T>(type: Newable<T>): T => container.get(type, { autobind: true }),
  };
};

export const connect = (name: string) =>
  mongoose.connect(process.env.TEST_MONGO_URI as string, { dbName: `three_m_test_${name}` });

export const clearDatabase = async () => {
  await Promise.all(Object.values(mongoose.models).map((model) => model.init()));
  await Promise.all(Object.values(mongoose.models).map((model) => model.deleteMany({})));
};

export const seedUser = async (balance: number, code = "USRA123") => {
  const user = await UserModel.create({
    userCode: code,
    fullName: "Test User",
    email: `${code}@example.com`,
    phone: "9876543210",
    password: "hashed",
    isVerified: true,
    kycStatus: KycStatusType.VERIFIED,
  });
  await WalletModel.create({ userId: user.id, balance, currency: CurrencyTypes.INR });
  return user.id as string;
};

export const seedStock = () =>
  StockModel.create({ symbol: "TCS", name: "TCS", exchange: "NSE", isVisible: true });

export const seedFund = () =>
  MutualFundModel.create({
    schemeCode: "100",
    schemeName: "Test Fund",
    source: "test",
    amc: "Test AMC",
    category: Object.values(FundCategory)[0],
    subCategory: Object.values(SubCategory)[0],
    risk: Object.values(RiskLevel)[0],
  });

export const balanceOf = async (userId: string) =>
  (await WalletModel.findOne({ userId }))?.balance;
