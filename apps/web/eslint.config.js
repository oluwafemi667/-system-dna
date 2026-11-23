import { defineConfig, globalIgnores } from "eslint/config";
import preset from "@system-dna/config/eslint";

export default defineConfig(
  globalIgnores([".next/**", "next-env.d.ts", "test-results/**", "playwright-report/**"]),
  preset,
  {
    files: ["**/*.test.ts", "**/*.test.tsx", "e2e/**/*.ts"],
    rules: { "system-dna/no-raw-color": "off", "no-console": "off" },
  },
);
