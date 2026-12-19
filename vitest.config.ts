import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    testTimeout: 30_000,
    hookTimeout: 30_000,
    fileParallelism: false,
    env: {
      MOLE_NO_SIGNAL_HANDLERS: "1",
      // node:sqlite is still experimental — keep CI/test output warning-free.
      NODE_OPTIONS: "--disable-warning=ExperimentalWarning",
    },
  },
});
