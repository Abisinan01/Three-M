import type { ResetPasswordDTO } from "@application/dto/auth/reset-password";
import type { IPasswordHashingService } from "@application/interfaces/services/externals/password-hashing.service.interface";
import { ErrorMessages } from "@shared/constants/error.messages";
import { AUTH_TYPES } from "@infrastructure/inversify_di/features/auth/auth.types";
import { USER_TYPES } from "@infrastructure/inversify_di/features/user/user.types";
import { redisClient } from "@infrastructure/providers/redis/redis.provider";
import {
  NotFoundError,
  ValidationError,
} from "@presentation/express/utils/error-handling";
import { inject, injectable } from "inversify";
import type { IResetPasswordUseCase } from "./interfaces/reset-password-usecase.interface";
import { IUserRepository } from "@application/interfaces/repositories/user/user-repository.interface";

@injectable()
export class ResetPasswordUseCase implements IResetPasswordUseCase {
  constructor(
    @inject(USER_TYPES.UserRepository) private readonly _userRepository: IUserRepository,
    @inject(AUTH_TYPES.IPasswordHashingService) private readonly _passwordHashingService: IPasswordHashingService,
  ) { }

  async execute(req: ResetPasswordDTO): Promise<void> {
    const user = await this._userRepository.findByField("email", req.email);
    if (!user) throw new NotFoundError(ErrorMessages.AUTH.USER_NOT_FOUND);

    const redisKey = `reset-token:${req.resetToken}`;
    const tokenOwnerId = await redisClient.get(redisKey);

    if (!tokenOwnerId)
      throw new ValidationError(ErrorMessages.AUTH.RESET_TOKEN_EXPIRED);

    if (tokenOwnerId !== user.id)
      throw new ValidationError(ErrorMessages.AUTH.RESET_TOKEN_INVALID);

    const hashedPassword = await this._passwordHashingService.hash(
      req.password,
    );

    await this._userRepository.updatePassword(
      user.id as string,
      hashedPassword,
    );
    await redisClient.del(redisKey);
  }
}
