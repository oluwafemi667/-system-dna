import { defineConfig } from "vitest/config";

// The archive-bomb tests build and scan large archives, which exceeds 5 s on a shared CI runner. Assertions are unchanged.
export default defineConfig({ test: { testTimeout: 60_000 } });
