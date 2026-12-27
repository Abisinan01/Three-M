import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const src = (dir: string) => fileURLToPath(new URL(`./src/${dir}`, import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      "@application": src("application"),
      "@domain": src("domain"),
      "@infrastructure": src("infrastructure"),
      "@presentation": src("presentation"),
      "@shared": src("shared"),
    },
  },
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    setupFiles: ["tests/setup.ts"],
    restoreMocks: true,
    // The app logs a lot; only show logs for tests that fail.
    silent: "passed-only",
  },
});
