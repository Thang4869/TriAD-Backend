import { defineConfig } from "vitest/config";
import os from "node:os";
import tsconfigPaths from "vite-tsconfig-paths";

const CPU_COUNT = Math.min(4, os.availableParallelism());

export default defineConfig({
  plugins: [tsconfigPaths()],
  test: {
    name: "integration",
    include: ["tests/integration/**/*.test.ts"],
    environment: "node",
    globalSetup: ["./tests/integration/global-setup.ts"],
    setupFiles: ["./tests/setup-env.ts", "./tests/integration/setup.ts"],
    // Match the unit project's worker cap so Vitest can schedule both projects together.
    pool: "forks",
    maxWorkers: CPU_COUNT,
    fileParallelism: true,
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
