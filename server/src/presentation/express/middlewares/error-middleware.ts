import { Error as MongooseError } from "mongoose";
import { HttpStatus } from "@domain/enum/express/status-code";
import AppError from "@presentation/express/utils/error-handling/app.error";
import { BaseError } from "@presentation/express/utils/error-handling/base-error";
import type { NextFunction, Request, Response } from "express";

export const errorMiddleware = (
  err: unknown,
  _req: Request,
  res: Response,
  _next: NextFunction,
) => {
  console.error("Error caught by middleware => ", err);

  if (err instanceof AppError) {
    return res.status(err.statusCode).json({
      status: false,
      message: err.message,
      data: err.data || null,
    });
  }

  if (err instanceof BaseError) {
    return res.status(err.statusCode).json({
      status: false,
      message: err.message,
    });
  }

  // A malformed id in the URL or body is the caller's mistake, not a server failure.
  if (err instanceof MongooseError.CastError) {
    return res.status(HttpStatus.BAD_REQUEST).json({
      status: false,
      message: `Invalid ${err.path}`,
    });
  }

  return res.status(HttpStatus.INTERNAL_SERVER_ERROR).json({
    status: false,
    message: "Something went wrong. Please try again later.",
  });
};
