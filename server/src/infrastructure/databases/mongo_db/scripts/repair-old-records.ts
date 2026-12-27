import { PortfolioStatus } from "@domain/entities/portfolio/enum/portfolio-status";
import { OrderSide } from "@domain/entities/stock/enum/order-side.enum";
import { OrderStatus } from "@domain/entities/stock/enum/order-status.enum";
import { OrderType } from "@domain/entities/stock/enum/order-type.enum";
import { SipStatus } from "@domain/enum/funds/sip.enums";
import { SipInstallmentStatus } from "@domain/enum/funds/sip-intallment-status";
import { roundToPaise } from "@domain/value-object/rounding";
import { InvestmentModel } from "@infrastructure/databases/mongo_db/models/schemas/mutual-fund/investment.schema";
import { SipModel } from "@infrastructure/databases/mongo_db/models/schemas/mutual-fund/sip.schema";
import { SipInstallmentModel } from "@infrastructure/databases/mongo_db/models/schemas/mutual-fund/sip-intallment.schema";
import { PortfolioModel } from "@infrastructure/databases/mongo_db/models/schemas/portfolio/portfolio.schema";
import { OrderModel } from "@infrastructure/databases/mongo_db/models/schemas/stock/order.schema";
import { WalletModel } from "@infrastructure/databases/mongo_db/models/schemas/user/wallet.schema";
import mongoose, { type ClientSession } from "mongoose";

interface RepairOptions {
  /** When the fixed version was deployed. Later records are already correct. */
  before: Date;
  /** Limit buys created earlier than this never took the reserved money. */
  reservedSince: Date;
  /** Without this nothing is written. */
  apply: boolean;
}

/**
 * Repairs records written by older versions and returns one line per record.
 * Running it again changes nothing that was already repaired.
 */
export const repairOldRecords = async (options: RepairOptions): Promise<string[]> => {
  const report: string[] = [];

  const repair = async (line: string, work: (session: ClientSession) => Promise<void>) => {
    if (options.apply) {
      const session = await mongoose.startSession();
      try {
        await session.withTransaction(() => work(session));
      } catch (error) {
        report.push(`FAILED ${line}: ${error instanceof Error ? error.message : error}`);
        return;
      } finally {
        await session.endSession();
      }
    }
    report.push(line);
  };

  await refundCancelledLimitBuys(options, repair);
  await cancelAbandonedMarketOrders(options, repair);
  await showHiddenHoldings(repair);
  await reopenUnpaidInstallments(repair, report);

  return report;
};

type Repair = (line: string, work: (session: ClientSession) => Promise<void>) => Promise<void>;

const refundCancelledLimitBuys = async (options: RepairOptions, repair: Repair) => {
  // One entry per refunded order, so a second run cannot refund it again.
  const refunds = mongoose.connection.collection<{ _id: string; amount: number; at: Date }>(
    "repair_refunds",
  );
  if (options.apply) await mongoose.connection.createCollection("repair_refunds").catch(() => {});
  const done = new Set((await refunds.find().toArray()).map((refund) => refund._id));

  const orders = await OrderModel.find({
    side: OrderSide.BUY,
    orderType: OrderType.LIMIT_ORDER,
    status: OrderStatus.CANCELLED,
    createdAt: { $gte: options.reservedSince },
    updatedAt: { $lt: options.before },
  }).lean();

  for (const order of orders) {
    const id = String(order._id);
    if (done.has(id)) continue;

    const amount = roundToPaise(order.price * order.quantity);
    await repair(`refund ${amount} to user ${order.userId} for order ${id}`, async (session) => {
      await refunds.insertOne({ _id: id, amount, at: new Date() }, { session });
      const wallet = await WalletModel.updateOne(
        { userId: order.userId },
        [{ $set: { balance: { $round: [{ $add: ["$balance", amount] }, 2] } } }],
        { session },
      );
      if (wallet.matchedCount !== 1) throw new Error("wallet not found");
    });
  }
};

const cancelAbandonedMarketOrders = async (options: RepairOptions, repair: Repair) => {
  const abandoned = {
    orderType: OrderType.MARKET_ORDER,
    status: OrderStatus.PENDING,
    createdAt: { $lt: options.before },
  };
  for (const order of await OrderModel.find(abandoned).lean()) {
    await repair(`cancel market order ${order._id}, which was never executed`, async (session) => {
      await OrderModel.updateOne(
        { ...abandoned, _id: order._id },
        { $set: { status: OrderStatus.CANCELLED } },
        { session },
      );
    });
  }
};

const showHiddenHoldings = async (repair: Repair) => {
  const hidden = {
    status: PortfolioStatus.CLOSED,
    $or: [{ quantity: { $gt: 0 } }, { units: { $gt: 0 } }],
  };
  for (const holding of await PortfolioModel.find(hidden).lean()) {
    await repair(`show holding ${holding._id} of user ${holding.userId} again`, async (session) => {
      await PortfolioModel.updateOne(
        { ...hidden, _id: holding._id },
        { $set: { status: PortfolioStatus.ACTIVE } },
        { session },
      );
    });
  }
};

/** The old retry marked an installment as paid although its payment had been rolled back. */
const reopenUnpaidInstallments = async (repair: Repair, report: string[]) => {
  const sips = await SipModel.find({
    status: { $in: [SipStatus.ACTIVE, SipStatus.PAUSED] },
  }).lean();

  for (const sip of sips) {
    const installments = await SipInstallmentModel.find({ sipId: sip._id })
      .sort({ installmentNo: 1 })
      .lean();
    const investments = await InvestmentModel.find({
      sipInstallmentId: { $in: installments.map((installment) => installment._id) },
    }).lean();
    const paid = new Set(investments.map((investment) => String(investment.sipInstallmentId)));
    const unpaid = installments.filter(
      ({ _id, status }) => status === SipInstallmentStatus.SUCCESS && !paid.has(String(_id)),
    );
    if (unpaid.length === 0) continue;

    const last = installments[installments.length - 1];
    if (unpaid.length > 1 || unpaid[0] !== last) {
      report.push(`CHECK BY HAND SIP ${sip._id}: an earlier installment was never paid`);
      continue;
    }

    await repair(
      `reopen installment ${last.installmentNo} (${last.amount}) of SIP ${sip._id}`,
      async (session) => {
        // Due today, so that missed months are not all charged at once.
        const today = new Date();
        await SipInstallmentModel.updateOne(
          { _id: last._id, status: SipInstallmentStatus.SUCCESS },
          {
            $set: { status: SipInstallmentStatus.PENDING, executionDate: today, retryCount: 0 },
            $unset: { investmentId: "", failureReason: "" },
          },
          { session },
        );
        await SipModel.updateOne(
          { _id: sip._id },
          { $set: { nextExecutionDate: today, executedInstallments: paid.size } },
          { session },
        );
      },
    );
  }
};
