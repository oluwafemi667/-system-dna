import js from "@eslint/js";
import { defineConfig, globalIgnores } from "eslint/config";
import tseslint from "typescript-eslint";
import plugin from "./plugin.js";

/**
 * Shared ESLint preset. Every package's eslint.config.js re-exports this.
 * Token definition files are the only place raw colors are allowed.
 */
export default defineConfig(
  globalIgnores(["dist/**", "node_modules/**", ".turbo/**", "coverage/**"]),
  js.configs.recommended,
  tseslint.configs.recommended,
  {
    plugins: { "system-dna": plugin },
    rules: {
      "system-dna/no-emoji": "error",
      "system-dna/no-raw-color": "error",
      "system-dna/no-large-radius": "error",
      "system-dna/no-off-scale-spacing": "error",
      "no-console": "error",
    },
  },
  {
    // Tests need to contain bad examples. Production code does not get this exemption.
    files: ["**/*.test.ts", "**/*.test.js"],
    rules: {
      "system-dna/no-raw-color": "off",
      "system-dna/no-large-radius": "off",
      "system-dna/no-off-scale-spacing": "off",
      "no-console": "off",
    },
  },
  {
    files: ["**/bench/**", "**/spike/**", "**/scripts/**"],
    rules: { "no-console": "off" },
  },
);
