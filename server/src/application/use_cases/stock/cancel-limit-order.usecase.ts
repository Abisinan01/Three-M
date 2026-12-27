import { OrderType } from "@domain/entities/stock/enum/order-type.enum";
import { inject, injectable } from "inversify";
import { STOCK_TYPES } from "@infrastructure/inversify_di/features/stock/stock.types";
import { USER_TYPES } from "@infrastructure/inversify_di/features/user/user.types";
import { IOrderRepository } from "@application/interfaces/repositories/stock/order-repository.interface";
import { IWalletRepository } from "@application/interfaces/repositories/user/wallet-repository.interface";
import { ICancelLimitOrderUseCase } from "./interfaces/cancel-limit-order-usecase.interface";
import { NotFoundError, ValidationError } from "@presentation/express/utils/error-handling";
import { ErrorMessages } from "@shared/constants/error.messages";
import { OrderStatus } from "@domain/entities/stock/enum/order-status.enum";
import { OrderSide } from "@domain/entities/stock/enum/order-side.enum";
import mongoose from "mongoose";

@injectable()
export class CancelLimitOrderUseCase implements ICancelLimitOrderUseCase {
    constructor(
        @inject(STOCK_TYPES.OrderRepository) private readonly _orderRepository: IOrderRepository,
        @inject(USER_TYPES.WalletRepository) private readonly _wallet: IWalletRepository,
    ) { }

    async execute(orderId: string, userId: string): Promise<void> {
        const session = await mongoose.startSession();

        try {
            await session.withTransaction(async () => {
                const order = await this._orderRepository.findById(orderId, session);

                if (!order) throw new NotFoundError(ErrorMessages.ORDER.NOT_FOUND);

                if (order.userId !== userId) {
                    throw new ValidationError(ErrorMessages.ORDER.UNAUTHORIZED);
                }

                if (order.status !== OrderStatus.PENDING) {
                    throw new ValidationError(ErrorMessages.ORDER.CANNOT_CANCEL);
                }

                order.markCancelled();
                await this._orderRepository.update(orderId, order, session);

                // Only limit buys reserve money when they are placed.
                if (order.side === OrderSide.BUY && order.orderType === OrderType.LIMIT_ORDER) {
                    const wallet = await this._wallet.findByUserId(userId, session);
                    if (!wallet) throw new NotFoundError(ErrorMessages.WALLET.NOT_FOUND);

                    wallet.credit(order.price * order.quantity);
                    await this._wallet.update(wallet.id as string, wallet, session);
                }
            });
        } finally {
            await session.endSession();
        }
    }
}
