import type { ICacheProvider } from "@application/interfaces/services/externals/redis-cache.provider.interface";
import { RedisCacheProvider } from "@infrastructure/providers/redis/redis-cache.provider";
import { rateLimit } from "@presentation/express/middlewares/rate-limit.middleware";
import { afterEach, describe, expect, it, vi } from "vitest";
import { serve } from "../helpers/http";

let close: (() => Promise<unknown>) | undefined;
afterEach(async () => {
  vi.useRealTimers();
  await close?.();
  close = undefined;
});

const start = async (cache: ICacheProvider = new RedisCacheProvider()) => {
  const server = await serve(
    "/login",
    rateLimit(cache, { name: "login", max: 2, windowSeconds: 60 }),
    (_req, res) => {
      res.json({ ok: true });
    },
  );
  close = server.close;
  return async (body: unknown) =>
    (await server.request("/login", { method: "POST", body })).status;
};

describe("login rate limit", () => {
  it("blocks an account after too many attempts, without affecting others", async () => {
    const attempt = await start();
    expect(await attempt({ email: "a@example.com" })).toBe(200);
    expect(await attempt({ email: "a@example.com" })).toBe(200);
    expect(await attempt({ email: "A@example.com " })).toBe(429);
    expect(await attempt({ email: "b@example.com" })).toBe(200);
  });

  it("cannot be reset by changing a second identifier", async () => {
    const attempt = await start();
    await attempt({ userCode: "USR123", email: "1@example.com" });
    await attempt({ userCode: "USR123", email: "2@example.com" });
    expect(await attempt({ userCode: "USR123", email: "3@example.com" })).toBe(429);
  });

  it("allows attempts again once the window has passed", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const attempt = await start();
    for (let i = 0; i < 3; i++) await attempt({ email: "a@example.com" });
    vi.setSystemTime(Date.now() + 61_000);
    expect(await attempt({ email: "a@example.com" })).toBe(200);
  });

  it("lets people in when Redis is down", async () => {
    const cache = { increment: vi.fn().mockRejectedValue(new Error("down")) };
    const attempt = await start(cache as unknown as ICacheProvider);
    expect(await attempt({ email: "a@example.com" })).toBe(200);
  });
});
