import { defineConfig, mergeConfig } from "vitest/config";
import base from "./vitest.config.mjs";

const config = mergeConfig(
  base,
  defineConfig({
    test: {
      globalSetup: ["tests/integration/mongo.ts"],
      // The files share one database server, and each one clears its own database.
      testTimeout: 20_000,
      hookTimeout: 60_000,
    },
  }),
);
config.test.include = ["tests/integration/**/*.itest.ts"];

export default config;
