import type { ICacheProvider } from "@application/interfaces/services/externals/redis-cache.provider.interface";
import { HttpStatus } from "@domain/enum/express/status-code";
import { logger } from "@infrastructure/providers/logger/pino.logger";
import AppError from "@presentation/express/utils/error-handling/app.error";
import { ErrorMessages } from "@shared/constants/error.messages";
import type { RequestHandler } from "express";

interface RateLimitOptions {
  name: string;
  max: number;
  windowSeconds: number;
}

/** Limits attempts per client IP and account. Use it after validateDTO. */
export const rateLimit = (
  cache: ICacheProvider,
  { name, max, windowSeconds }: RateLimitOptions,
): RequestHandler => async (req, res, next) => {
  const { email, userCode, adminCode } = req.body ?? {};
  // Each identifier has its own counter, so changing an unused one does not reset the limit.
  const accounts = [email, userCode, adminCode]
    .filter(Boolean)
    .map((id) => String(id).trim().toLowerCase());
  if (accounts.length === 0) accounts.push("");

  let attempts: number;
  try {
    const counts = await Promise.all(
      accounts.map((account) =>
        cache.increment(`rate-limit:${name}:${req.ip}:${account}`, windowSeconds),
      ),
    );
    attempts = Math.max(...counts);
  } catch (error) {
    // A Redis outage should not lock everyone out.
    logger.error({ error }, "Rate limiter unavailable");
    return next();
  }

  if (attempts > max) {
    res.setHeader("Retry-After", String(windowSeconds));
    return next(new AppError(ErrorMessages.AUTH.TOO_MANY_ATTEMPTS, HttpStatus.TOO_MANY_REQUESTS));
  }
  next();
};
