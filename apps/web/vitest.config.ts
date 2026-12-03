import { defineConfig } from "vitest/config";

export default defineConfig({
  oxc: { jsx: { runtime: "automatic" } },
  test: { environment: "node", include: ["app/**/*.test.ts", "app/**/*.test.tsx", "shell/**/*.test.ts", "server/**/*.test.ts"] },
});
