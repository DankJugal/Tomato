import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    globalSetup: ["tests/globalSetup.ts"],
    fileParallelism: false,
    testTimeout: 30_000,
    env: {
      DATABASE_URL: process.env.TEST_DATABASE_URL ?? "postgres://postgres:postgres@localhost:5433/tomato_test",
      REDIS_URL: process.env.TEST_REDIS_URL ?? "redis://localhost:6380/15",
      ENABLE_EVAL: "true",
      WEBHOOK_SECRET: "whsec_aiopen_r2_test",
      LOG_LEVEL: "silent",
      ANTHROPIC_API_KEY: "",
      ANTHROPIC_AUTH_TOKEN: "",
      SUPPORT_LLM: "false",
    },
  },
});
