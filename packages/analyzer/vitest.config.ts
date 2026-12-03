import { defineConfig } from "vitest/config";

// Each test builds a real TypeScript program, which takes seconds on a shared CI runner. The assertions are unchanged.
export default defineConfig({ test: { testTimeout: 60_000 } });
