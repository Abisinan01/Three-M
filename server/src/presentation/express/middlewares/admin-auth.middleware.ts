import type { JwtPayload } from "@domain/types/jwt-payload.type";
import { Role } from "@domain/enum/users/user-role.enum";
import { ErrorMessages } from "@shared/constants/error.messages";
import type { NextFunction, Request, Response } from "express";
import jwt from "jsonwebtoken";
import { env } from "../utils/constants/env.constants";
import { ForbiddenError, UnauthorizedError } from "../utils/error-handling";
import { injectable } from "inversify";

@injectable()
export class AdminAuthMiddleware {

  async handle(req: Request, _res: Response, next: NextFunction) {
    try {
      const { accessToken } = req.cookies;
      if (!accessToken) {
        throw new UnauthorizedError("Unauthorized access");
      }

      const decoded = jwt.verify(
        accessToken,
        env.ACCESS_SECRET
      ) as JwtPayload;

      // User and admin tokens share a secret, so a valid signature is not enough.
      if (decoded.role !== Role.ADMIN) {
        throw new ForbiddenError(ErrorMessages.AUTH.FORBIDDEN);
      }

      req.user = decoded;
      next();
    } catch (error) {
      // An expired token must be a 401: that is what makes the client refresh it.
      next(error instanceof jwt.JsonWebTokenError
        ? new UnauthorizedError(ErrorMessages.AUTH.UNAUTHORIZED)
        : error);
    }
  }
}