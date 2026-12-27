import { WalletEntity } from "@domain/entities/user/wallet.entity";
import { BaseRepository } from "../base.repository";
import { injectable } from "inversify";
import { WalletMapper } from "@infrastructure/mappers/user/wallet.mapper";
import { ClientSession } from "mongoose";
import { IWalletRepository } from "@application/interfaces/repositories/user/wallet-repository.interface";
import { WalletDocument, WalletModel } from "@infrastructure/databases/mongo_db/models/schemas/user/wallet.schema";
import AppError from "@presentation/express/utils/error-handling/app.error";
import { ErrorMessages } from "@shared/constants/error.messages";

// Unlike $inc, this also removes float errors: $inc turns 0.1 + 0.2 into 0.30000000000000004.
const addToBalance = (amount: number) => [
    { $set: { balance: { $round: [{ $add: ["$balance", amount] }, 2] } } },
];

@injectable()
export class WalletRepository extends BaseRepository<WalletEntity, WalletDocument> implements IWalletRepository {
    constructor() {
        super(WalletModel, WalletMapper)
    }

    async debit(userId: string, amount: number, session: ClientSession): Promise<void> {
        const res = await this.model.findOneAndUpdate(
            {
                userId,
                balance: { $gte: amount },
            },
            addToBalance(-amount),
            { session }
        );

        if (!res) {
            throw new AppError(ErrorMessages.WALLET.CONCURRENT_MODIFICATION);
        }
    };

    async credit(userId: string, amount: number, session: ClientSession): Promise<void> {
        await this.model.findOneAndUpdate(
            { userId },
            addToBalance(amount),
            { session }
        );

    }

    async findByUserId(userId: string, session?: ClientSession): Promise<WalletEntity | null> {
        const doc = await this.model.findOne(
            { userId },
            null,
            session ? { session } : undefined
        );

        if (!doc) return null;

        return this.mapper.toDomain(doc);
    }
}