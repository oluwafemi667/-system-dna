import { RuleTester } from "eslint";
import { describe, it } from "vitest";
import plugin from "./plugin.js";

RuleTester.describe = describe;
RuleTester.it = it;

const tester = new RuleTester({ languageOptions: { ecmaVersion: 2023, sourceType: "module" } });

// Characters are built from code points so this test file itself never contains an emoji.
const ROCKET = String.fromCodePoint(0x1f680);
const HEART_PRESENTATION = `${String.fromCodePoint(0x2764)}${String.fromCodePoint(0xfe0f)}`;

tester.run("no-emoji", plugin.rules["no-emoji"], {
  valid: [
    { code: 'const label = "Analysis complete";' },
    { code: 'const mark = "\\u00a9 2026 SYSTEM DNA";' },
    { code: `const check = "${String.fromCodePoint(0x2713)}";` },
  ],
  invalid: [
    { code: `const x = "${ROCKET}";`, errors: [{ messageId: "emoji" }] },
    { code: `// ${HEART_PRESENTATION}\nconst x = 1;`, errors: [{ messageId: "emoji" }] },
  ],
});

tester.run("no-raw-color", plugin.rules["no-raw-color"], {
  valid: [
    { code: 'const c = "var(--accent)";' },
    { code: 'const id = "abc-1234";' },
  ],
  invalid: [
    { code: 'const c = "#5EEAD4";', errors: [{ messageId: "rawColor" }] },
    { code: 'const c = "#fff";', errors: [{ messageId: "rawColor" }] },
    { code: "const c = `rgb(1 2 3)`;", errors: [{ messageId: "rawColor" }] },
    { code: 'const c = "oklch(0.7 0.1 180)";', errors: [{ messageId: "rawColor" }] },
  ],
});

tester.run("no-large-radius", plugin.rules["no-large-radius"], {
  valid: [
    { code: 'const c = "rounded-sm rounded-md";' },
    { code: 'const c = "rounded-[6px]";' },
    { code: 'const c = "border-radius: 4px";' },
    { code: 'const c = "surrounded-by";' },
  ],
  invalid: [
    { code: 'const c = "rounded-xl p-4";', errors: [{ messageId: "radius" }] },
    { code: 'const c = "p-4 rounded-full";', errors: [{ messageId: "radius" }] },
    { code: 'const c = "rounded-t-2xl";', errors: [{ messageId: "radius" }] },
    { code: 'const c = "rounded-[12px]";', errors: [{ messageId: "radius" }] },
    { code: 'const c = "border-radius: 0.75rem";', errors: [{ messageId: "radius" }] },
  ],
});

tester.run("no-off-scale-spacing", plugin.rules["no-off-scale-spacing"], {
  valid: [
    { code: 'const c = "p-4 px-2 py-0.5 gap-3 mt-6 -mb-px gap-px space-y-8 md:px-12 hover:gap-1";' },
    { code: 'const c = "scroll-mt-16 translate-x-[13px] h-7 size-3 min-w-32";' },
    { code: 'const c = "padding: 12px; margin: 0px; gap: 24px";' },
  ],
  invalid: [
    { code: 'const c = "px-1.5";', errors: [{ messageId: "offScale" }] },
    { code: 'const c = "flex gap-10";', errors: [{ messageId: "offScale" }] },
    { code: 'const c = "p-[13px]";', errors: [{ messageId: "offScale" }] },
    { code: 'const c = "md:hover:-mt-5";', errors: [{ messageId: "offScale" }] },
    { code: 'const c = "data-[state=open]:py-7";', errors: [{ messageId: "offScale" }] },
    { code: 'const c = "gap-y-1.5 text-ui";', errors: [{ messageId: "offScale" }] },
    { code: 'const c = "padding: 10px";', errors: [{ messageId: "offScale" }] },
  ],
});
