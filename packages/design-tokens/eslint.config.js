import { defineConfig } from "eslint/config";
import preset from "@system-dna/config/eslint";

// The token definition file is the only place in the repository where raw colors are allowed.
export default defineConfig(preset, {
  files: ["src/tokens.ts"],
  rules: { "system-dna/no-raw-color": "off" },
});
