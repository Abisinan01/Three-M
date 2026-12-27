import type { JwtPayload } from "@domain/types/jwt-payload.type";
import { JwtProvider } from "@infrastructure/providers/jwt/jwt.provider";
import { logger } from "@infrastructure/providers/logger/pino.logger";
import { AdminAuthMiddleware } from "@presentation/express/middlewares/admin-auth.middleware";
import { AuthMiddleware } from "@presentation/express/middlewares/auth.middleware";
import type { RequestHandler } from "express";
import jwt from "jsonwebtoken";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ADMIN_ID, InMemoryUsers, USER_ID } from "../helpers/fixtures";
import { serve } from "../helpers/http";

const tokens = new JwtProvider();
const userPayload = { id: USER_ID, email: "user@example.com", role: "user" };
const adminPayload = { id: ADMIN_ID, email: "admin@example.com", role: "admin" };
const userToken = () => tokens.generateAccessToken(userPayload);
const adminToken = () => tokens.generateAccessToken(adminPayload);
const expired = (payload: JwtPayload) =>
  jwt.sign(payload, process.env.JWT_ACCESS_SECRET as string, { expiresIn: -10 });

let close: (() => Promise<unknown>) | undefined;
afterEach(async () => {
  await close?.();
  close = undefined;
});

const get = async (middleware: AuthMiddleware | AdminAuthMiddleware, accessToken?: string) => {
  const guard: RequestHandler = (req, res, next) => middleware.handle(req, res, next);
  const server = await serve("/protected", guard, (req, res) => {
    res.json({ user: req.user });
  });
  close = server.close;
  return server.request("/protected", {
    cookie: accessToken && `accessToken=${accessToken}`,
  });
};

// `it.fails` marks a KNOWN BUG: it passes while the bug exists. Fixing the bug makes
// the test fail, which is the reminder to change `it.fails` to `it`.

describe("user routes", () => {
  const guard = (users = new InMemoryUsers({})) => new AuthMiddleware(users.asRepository());

  it("lets a logged-in user through and exposes who they are", async () => {
    const response = await get(guard(), userToken());
    expect(response.status).toBe(200);
    expect(response.body.user).toMatchObject({ id: USER_ID, role: "user" });
  });

  it("returns 401 without a token", async () => {
    expect((await get(guard())).status).toBe(401);
  });

  it("returns 404 when the user no longer exists", async () => {
    expect((await get(guard(new InMemoryUsers()), userToken())).status).toBe(404);
  });

  it("returns 403 and clears both cookies for a blocked user", async () => {
    const response = await get(guard(new InMemoryUsers({ isBlocked: true })), userToken());
    expect(response.status).toBe(403);
    expect(response.setCookies).toEqual([
      expect.stringMatching(/^accessToken=;/),
      expect.stringMatching(/^refreshToken=;/),
    ]);
  });

  it("does not accept a refresh token as an access token", async () => {
    const response = await get(guard(), tokens.generateRefreshToken(userPayload));
    expect(response.status).not.toBe(200);
  });

  it.fails("KNOWN BUG: returns 401 for an expired token, so the client refreshes it", async () => {
    expect((await get(guard(), expired(userPayload))).status).toBe(401); // currently 500
  });

  it.fails("KNOWN BUG: does not write the access token to the logs", async () => {
    const info = vi.spyOn(logger, "info").mockImplementation(() => {});
    const token = userToken();
    await get(guard(), token);
    expect(JSON.stringify(info.mock.calls)).not.toContain(token);
  });
});

describe("admin routes", () => {
  const guard = new AdminAuthMiddleware();

  it("lets an admin through", async () => {
    const response = await get(guard, adminToken());
    expect(response.status).toBe(200);
    expect(response.body.user).toMatchObject({ id: ADMIN_ID, role: "admin" });
  });

  it("returns 401 without a token", async () => {
    expect((await get(guard)).status).toBe(401);
  });

  it("rejects a token signed with the wrong secret", async () => {
    const forged = jwt.sign(adminPayload, "wrong-secret");
    expect((await get(guard, forged)).status).not.toBe(200);
  });

  it("rejects a normal user's token", async () => {
    expect((await get(guard, userToken())).status).toBe(403);
  });

  it("rejects a token that has no role", async () => {
    const { role: _role, ...noRole } = adminPayload;
    expect((await get(guard, tokens.generateAccessToken(noRole))).status).toBe(403);
  });

  it.fails("KNOWN BUG: returns 401 for an expired token, so the client refreshes it", async () => {
    expect((await get(guard, expired(adminPayload))).status).toBe(401); // currently 500
  });
});
