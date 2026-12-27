import { roundToPaise } from "@domain/value-object/rounding";
import { inject, injectable } from "inversify";
import { ICreateCheckoutSessionUseCase } from "./interfaces/create-checkout-session-usecase.interface";
import { IPaymentGateway } from "@application/interfaces/services/payment/payment-gateway.interface";
import { CreatePaymentRequest } from "@application/dto/payment/create-payment-req.dto";
import { IPlanRepository } from "@application/interfaces/repositories/subscriptions/plan-repository.interface";
import { IUserRepository } from "@application/interfaces/repositories/user/user-repository.interface";
import { IWalletRepository } from "@application/interfaces/repositories/user/wallet-repository.interface";
import { SubscriptionPlans } from "@domain/entities/subscription/enums/plans.enum";
import { WalletStatus } from "@domain/enum/wallet/wallet-status.enum";
import { NotFoundError, UnauthorizedError, ValidationError } from "@presentation/express/utils/error-handling";
import { ErrorMessages } from "@shared/constants/error.messages";

import { PAYMENT_TYPES } from "@infrastructure/inversify_di/features/payment/payment.types";
import { SUBSCRIPTION_TYPES } from "@infrastructure/inversify_di/features/subscription/subscription.types";
import { USER_TYPES } from "@infrastructure/inversify_di/features/user/user.types";

const MAX_TOP_UP = 100000;

/**
 * Everything that could make fulfilment fail is checked here, before Stripe takes the money.
 */
@injectable()
export class CreateCheckoutSessionUseCase implements ICreateCheckoutSessionUseCase {

    constructor(
        @inject(PAYMENT_TYPES.PaymentGateway) private readonly _paymentGateway: IPaymentGateway,
        @inject(USER_TYPES.UserRepository) private readonly _userRepository: IUserRepository,
        @inject(USER_TYPES.WalletRepository) private readonly _walletRepository: IWalletRepository,
        @inject(SUBSCRIPTION_TYPES.PlanRepository) private readonly _planRepository: IPlanRepository,
    ) { }

    async execute(data: CreatePaymentRequest): Promise<{ url: string }> {

        const { userId, purpose } = data;

        if (!userId) {
            throw new UnauthorizedError(ErrorMessages.AUTH.UNAUTHORIZED);
        }

        const user = await this._userRepository.findById(userId);
        if (!user) throw new NotFoundError(ErrorMessages.AUTH.USER_NOT_FOUND);
        if (!user.isVerified) throw new ValidationError(ErrorMessages.USER.NOT_VERIFIED);

        const amount = await this.resolveAmount(data);

        return await this._paymentGateway.createCheckoutSession({ userId, purpose, amount });
    }

    private async resolveAmount({ userId, purpose, amount }: CreatePaymentRequest): Promise<number> {
        switch (purpose) {
            case "SUBSCRIPTION":
                return this.premiumPrice();
            case "TOPUP":
                return this.topUpAmount(userId, roundToPaise(Number(amount)));
            default:
                throw new ValidationError(ErrorMessages.PAYMENT.INVALID_PURPOSE);
        }
    }

    // The price comes from the plan. The amount sent by the browser is ignored.
    private async premiumPrice(): Promise<number> {
        const plan = await this._planRepository.findByCode(SubscriptionPlans.PREMIUM);
        if (!plan?.isActive || plan.price <= 0) {
            throw new ValidationError(ErrorMessages.SUBSCRIPTION.PLAN_UNAVAILABLE);
        }
        return plan.price;
    }

    private async topUpAmount(userId: string, amount: number): Promise<number> {
        if (!Number.isFinite(amount) || amount <= 0) {
            throw new ValidationError(ErrorMessages.PAYMENT.INVALID_AMOUNT);
        }

        if (amount > MAX_TOP_UP) {
            throw new ValidationError(ErrorMessages.PAYMENT.LIMIT_EXCEEDED);
        }

        const wallet = await this._walletRepository.findByUserId(userId);
        if (!wallet) throw new NotFoundError(ErrorMessages.WALLET.NOT_FOUND);

        if (wallet.status === WalletStatus.FROZEN) {
            throw new ValidationError(ErrorMessages.USER.WALLET_INCONSISTENCY);
        }

        if (!wallet.canCredit(amount)) {
            throw new ValidationError(ErrorMessages.PAYMENT.WALLET_BALANCE_EXCEEDED);
        }

        return amount;
    }
}
