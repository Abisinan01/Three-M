import type { AddressInfo } from "node:net";
import { errorMiddleware } from "@presentation/express/middlewares/error-middleware";
import cookieParser from "cookie-parser";
import express, { type RequestHandler } from "express";

/** Serves handlers with the app's real cookie, JSON and error middleware on a free port. */
export const serve = async (path: string, ...handlers: RequestHandler[]) => {
  const app = express();
  app.use(cookieParser());
  app.use(express.json());
  app.use(path, ...handlers);
  app.use(errorMiddleware);

  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((done) => server.once("listening", () => done()));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const request = async (
    url: string,
    { method = "GET", body, cookie }: { method?: string; body?: unknown; cookie?: string } = {},
  ) => {
    const response = await fetch(base + url, {
      method,
      headers: { "Content-Type": "application/json", ...(cookie ? { Cookie: cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return {
      status: response.status,
      // biome-ignore lint/suspicious/noExplicitAny: response shapes differ per route
      body: (await response.json()) as any,
      setCookies: response.headers.getSetCookie(),
    };
  };

  return { request, close: () => new Promise((done) => server.close(done)) };
};

/** Turns Set-Cookie headers into a Cookie request header. */
export const toCookieHeader = (setCookies: string[]) =>
  setCookies.map((cookie) => cookie.split(";")[0]).join("; ");
