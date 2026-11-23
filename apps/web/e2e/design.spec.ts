import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { interactiveStates } from "@system-dna/ui";

const WIDTHS = [375, 768, 1440] as const;
const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"];

async function settle(page: Page): Promise<void> {
  await page.goto("/design");
  await page.evaluate(() => document.fonts.ready);
  // Forced-open overlays position themselves after layout. Give them a frame to settle.
  await page.waitForTimeout(300);
}

for (const width of WIDTHS) {
  test.describe(`at ${width}px`, () => {
    test.use({ viewport: { width, height: 900 } });

    test("axe finds no violations on /design", async ({ page }) => {
      await settle(page);
      // Floating layers are scanned in their own test: axe's landmark rule does not apply to them.
      const results = await new AxeBuilder({ page }).exclude("[data-radix-popper-content-wrapper]").withTags(TAGS).analyze();
      expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(" | ")}`)).toEqual([]);
    });

    test("axe finds no violations in the open tooltip, popover and menu", async ({ page }) => {
      await settle(page);
      const layers = await page.locator("[data-radix-popper-content-wrapper]").count();
      expect(layers).toBe(3);
      const results = await new AxeBuilder({ page })
        .include("[data-radix-popper-content-wrapper]")
        .disableRules(["region"])
        .withTags(TAGS)
        .analyze();
      expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(" | ")}`)).toEqual([]);
    });

    test("the page does not scroll horizontally", async ({ page }) => {
      await settle(page);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow).toBe(0);
    });

    test("visual baseline: every section", async ({ page }) => {
      await settle(page);
      const ids = await page.locator("main section[id]").evaluateAll((els) => els.map((e) => e.id));
      expect(ids.length).toBeGreaterThanOrEqual(8);
      for (const id of ids) {
        const section = page.locator(`#${id}`);
        await section.scrollIntoViewIfNeeded();
        await page.waitForTimeout(150);
        await expect(section).toHaveScreenshot(`${id}-${width}.png`);
      }
    });
  });
}

test.describe("interactive states (modal, so they cannot sit open on the page)", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("the interactive state list matches the manifest", () => {
    expect(Object.keys(interactiveStates).sort()).toEqual(["CommandPalette", "Dialog", "Select", "Sheet"]);
  });

  test("Select: opens, is accessible while open, selects with the keyboard", async ({ page }) => {
    await settle(page);
    const trigger = page.getByRole("combobox", { name: "Branch" }).first();
    await trigger.scrollIntoViewIfNeeded();
    await trigger.click();
    const listbox = page.getByRole("listbox");
    await expect(listbox).toBeVisible();
    const results = await new AxeBuilder({ page }).include('[role="listbox"]').withTags(TAGS).analyze();
    expect(results.violations).toEqual([]);
    await expect(listbox).toHaveScreenshot("select-open.png");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await expect(listbox).toBeHidden();
    await expect(trigger).toContainText(/main|release/);
  });

  test("Dialog: opens, traps focus, closes with Escape and returns focus", async ({ page }) => {
    await settle(page);
    const open = page.locator("#overlays").getByRole("button", { name: "Delete project" });
    await open.scrollIntoViewIfNeeded();
    await open.click();
    const dialog = page.getByRole("dialog", { name: "Delete this project?" });
    await expect(dialog).toBeVisible();
    const results = await new AxeBuilder({ page }).include('[role="dialog"]').withTags(TAGS).analyze();
    expect(results.violations).toEqual([]);
    for (let i = 0; i < 6; i++) await page.keyboard.press("Tab");
    expect(await page.evaluate(() => document.activeElement?.closest('[role="dialog"]') !== null)).toBe(true);
    await expect(dialog).toHaveScreenshot("dialog-open.png");
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(open).toBeFocused();
  });

  test("Sheet: opens, is accessible, closes with Escape and returns focus", async ({ page }) => {
    await settle(page);
    const open = page.getByRole("button", { name: "Open inspector sheet" });
    await open.scrollIntoViewIfNeeded();
    await open.click();
    const sheet = page.getByRole("dialog", { name: "Inspector" });
    await expect(sheet).toBeVisible();
    const results = await new AxeBuilder({ page }).include('[role="dialog"]').withTags(TAGS).analyze();
    expect(results.violations).toEqual([]);
    await page.keyboard.press("Escape");
    await expect(sheet).toBeHidden();
    await expect(open).toBeFocused();
  });

  test("CommandPalette: opens, filters, is accessible, closes with Escape and returns focus", async ({ page }) => {
    await settle(page);
    const open = page.getByRole("button", { name: "Open command palette" });
    await open.scrollIntoViewIfNeeded();
    await open.click();
    const palette = page.getByRole("dialog", { name: "Command palette" });
    await expect(palette).toBeVisible();
    await expect(page.getByRole("combobox")).toBeFocused();
    const results = await new AxeBuilder({ page }).include('[role="dialog"]').withTags(TAGS).analyze();
    expect(results.violations).toEqual([]);
    await page.keyboard.type("zzzzzz");
    await expect(palette.getByText("Nothing matches.")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(palette).toBeHidden();
    await expect(open).toBeFocused();
  });
});

test.describe("page properties", () => {
  test("fonts are self-hosted: no request leaves the origin", async ({ page }) => {
    const external: string[] = [];
    page.on("request", (r) => {
      const u = new URL(r.url());
      if (u.hostname !== "localhost" && u.protocol.startsWith("http")) external.push(r.url());
    });
    await settle(page);
    expect(external).toEqual([]);
    const loaded = await page.evaluate(async () => {
      await document.fonts.ready;
      return [document.fonts.check('13px "Hanken Grotesk Variable"'), document.fonts.check('13px "JetBrains Mono Variable"')];
    });
    expect(loaded).toEqual([true, true]);
  });

  test("keyboard: the skip link is the first stop and moves focus to main", async ({ page }) => {
    await page.goto("/");
    await page.keyboard.press("Tab");
    const skip = page.getByRole("link", { name: "Skip to content" });
    await expect(skip).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/#main$/);
  });

  test("keyboard: a focused button shows the 2px accent ring", async ({ page }) => {
    await settle(page);
    const button = page.getByRole("button", { name: "Primary" });
    await button.focus();
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Tab");
    const outline = await button.evaluate((el) => {
      const s = getComputedStyle(el);
      return { width: s.outlineWidth, style: s.outlineStyle, offset: s.outlineOffset };
    });
    expect(outline).toEqual({ width: "2px", style: "solid", offset: "2px" });
  });

  test("home page: honest about what exists and passes axe", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByRole("heading", { level: 1 })).toContainText("Evidence-backed dependency and impact analysis");
    await expect(page.getByText("no repository can be analyzed")).toBeVisible();
    const results = await new AxeBuilder({ page }).withTags(TAGS).analyze();
    expect(results.violations).toEqual([]);
  });

  test("no emoji in rendered text", async ({ page }) => {
    await settle(page);
    const text = await page.locator("body").innerText();
    expect(text).not.toMatch(/\p{Extended_Pictographic}/u);
  });
});
