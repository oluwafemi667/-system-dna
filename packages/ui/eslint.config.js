import { defineConfig } from "eslint/config";
import preset from "@system-dna/config/eslint";

export default defineConfig(
  preset,
  {
    // Nothing imports icons directly (design strategy section 4): everything goes through <Icon />.
    files: ["src/**/*.{ts,tsx}"],
    ignores: ["src/icons.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        { paths: [{ name: "lucide-react", message: "Import icons through src/icons.ts and render them with <Icon />." }] },
      ],
    },
  },
  {
    files: ["**/*.test.tsx", "vitest.setup.ts"],
    rules: { "system-dna/no-raw-color": "off", "no-console": "off" },
  },
);
