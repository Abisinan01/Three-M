import "reflect-metadata";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, vi } from "vitest";
import { fakeRedis } from "./helpers/fake-redis";

// Tests must never read the real .env or reach real services.
vi.mock("dotenv", () => ({ default: { config: () => ({}) }, config: () => ({}) }));
vi.mock("@infrastructure/providers/redis/redis.provider", async () => {
  const helper = await import("./helpers/fake-redis");
  return { redisClient: helper.fakeRedis };
});
vi.mock("@infrastructure/providers/logger/pino.logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

// Give every variable the app requires a placeholder, including ones added later.
const envSource = readFileSync(
  resolve(process.cwd(), "src/presentation/express/utils/constants/env.constants.ts"),
  "utf8",
);
for (const [, name] of envSource.matchAll(/requireEnv\(["'](\w+)["']\)/g)) {
  process.env[name] = `test-${name.toLowerCase()}`;
}
process.env.JWT_ACCESS_EXPIRES_IN = "900";
process.env.JWT_REFRESH_EXPIRES_IN = "604800";
process.env.TTL = "300";

beforeEach(() => fakeRedis.clear());
