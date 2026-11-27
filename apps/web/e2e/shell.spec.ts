import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"];
const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 375, height: 800 };

async function open(page: Page, path: string): Promise<void> {
  await page.goto(path);
  await page.evaluate(() => document.fonts.ready);
  await page.waitForLoadState("networkidle");
}

async function scan(page: Page, exclude: string[] = []) {
  let b = new AxeBuilder({ page }).withTags(TAGS);
  for (const e of exclude) b = b.exclude(e);
  const r = await b.analyze();
  return r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(" | ")}`);
}

test.describe("desktop shell", () => {
  test.use({ viewport: DESKTOP });

  test("sample overview: four regions, labeled sample data, no axe violations", async ({ page }) => {
    await open(page, "/sample/overview");
    await expect(page.getByRole("navigation", { name: "Workspaces" }).first()).toBeVisible();
    await expect(page.getByRole("complementary", { name: "Sidebar" })).toBeVisible();
    await expect(page.getByRole("main")).toBeVisible();
    await expect(page.getByRole("complementary", { name: "Inspector" })).toBeVisible();
    await expect(page.getByRole("note")).toContainText("not the analysis of any repository");
    await expect(page.getByRole("banner").getByText("Sample data").first()).toBeVisible();
    expect(await scan(page)).toEqual([]);
    await expect(page).toHaveScreenshot("sample-overview.png");
  });

  test("selecting an entity shows relations, evidence tiers and source in the inspector", async ({ page }) => {
    await open(page, "/sample/graph");
    await page.getByRole("textbox", { name: "Search this list" }).fill("createInvoice");
    await page.getByRole("treeitem", { name: "createInvoice" }).click();
    const inspector = page.getByRole("complementary", { name: "Inspector" });
    await expect(inspector.getByRole("heading", { name: "createInvoice" })).toBeVisible();
    await expect(inspector.getByText("writes to")).toBeVisible();
    await expect(inspector.getByRole("button", { name: "Show impact" })).toBeDisabled();
    await expect(inspector.getByText("impact analysis needs a real analysis")).toBeVisible();
    expect(await scan(page)).toEqual([]);
    await expect(page).toHaveScreenshot("sample-inspector.png");
    // Following a relation moves the selection.
    await inspector.getByRole("button", { name: /calculateTax/ }).click();
    await expect(inspector.getByRole("heading", { name: "calculateTax" })).toBeVisible();
    await expect(inspector.getByText("Calls a function chosen by a string at runtime.")).toHaveCount(0);
    await expect(inspector.getByText("The URL is built from an environment variable")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(inspector.getByText("Nothing selected")).toBeVisible();
  });

  test("unresolved relations are shown with their reason", async ({ page }) => {
    await open(page, "/sample/graph");
    await page.getByRole("textbox", { name: "Search this list" }).fill("listInvoices");
    await page.getByRole("treeitem", { name: "listInvoices" }).click();
    const inspector = page.getByRole("complementary", { name: "Inspector" });
    await expect(inspector.getByText("No target could be determined")).toBeVisible();
    await expect(inspector.getByText("Calls a function chosen by a string at runtime.")).toBeVisible();
  });

  test("sidebar search filters the list and says when nothing matches", async ({ page }) => {
    await open(page, "/sample/explore");
    const search = page.getByRole("textbox", { name: "Search this list" });
    await search.fill("tax");
    await expect(page.getByRole("treeitem", { name: "tax.ts" })).toBeVisible();
    await expect(page.getByRole("treeitem", { name: "invoice.ts" })).toHaveCount(0);
    await search.fill("qqqqq");
    await expect(page.getByText("Nothing matches")).toBeVisible();
  });

  test("Explore shows source for a file that has it, and says so when it does not", async ({ page }) => {
    await open(page, "/sample/explore");
    await page.getByRole("textbox", { name: "Search this list" }).fill("invoice.ts");
    await page.getByRole("treeitem", { name: "invoice.ts" }).first().click();
    await expect(page.getByRole("main").getByText("export async function createInvoice")).toBeVisible();
    await page.getByRole("textbox", { name: "Search this list" }).fill("schema.ts");
    await page.getByRole("treeitem", { name: "schema.ts" }).click();
    await expect(page.getByText("No source in the sample for this file")).toBeVisible();
  });

  test("Data and API workspaces derive from the sample's relations", async ({ page }) => {
    await open(page, "/sample/data");
    await expect(page.getByRole("main").getByText("Read by listInvoices. Written by createInvoice.")).toBeVisible();
    await open(page, "/sample/api");
    await expect(page.getByRole("main").getByText(/Calls createInvoice/)).toBeVisible();
  });

  test("Graph and Impact say they are not built", async ({ page }) => {
    await open(page, "/sample/graph");
    await expect(page.getByText("The graph view is not built yet")).toBeVisible();
    await open(page, "/sample/impact");
    await expect(page.getByText("Impact analysis is not built yet")).toBeVisible();
  });

  test("command palette: Ctrl+K opens, finds an entity, selects it, returns focus", async ({ page }) => {
    await open(page, "/sample/graph");
    await page.keyboard.press("Control+k");
    const palette = page.getByRole("dialog", { name: "Command palette" });
    await expect(palette).toBeVisible();
    await page.keyboard.type("calculatetax");
    await expect(palette.getByRole("option", { name: /calculateTax/ })).toBeVisible();
    await expect(palette).toHaveScreenshot("palette-search.png");
    await page.keyboard.press("Enter");
    await expect(palette).toBeHidden();
    await expect(page.getByRole("complementary", { name: "Inspector" }).getByRole("heading", { name: "calculateTax" })).toBeVisible();
    await page.keyboard.press("Control+k");
    await page.keyboard.press("Escape");
    await expect(palette).toBeHidden();
  });

  test("command palette can navigate to a workspace", async ({ page }) => {
    await open(page, "/sample/overview");
    await page.keyboard.press("Control+k");
    await page.keyboard.type("Data");
    await page.getByRole("option", { name: /^Data/ }).first().click();
    await expect(page).toHaveURL(/\/sample\/data$/);
  });

  test("keyboard: g then a workspace key navigates; plain keys are ignored while typing", async ({ page }) => {
    await open(page, "/sample/overview");
    await page.keyboard.press("g");
    await page.keyboard.press("d");
    await expect(page).toHaveURL(/\/sample\/data$/);
    await page.keyboard.press("g");
    await page.keyboard.press("a");
    await expect(page).toHaveURL(/\/sample\/api$/);
    await page.getByRole("textbox", { name: "Search this list" }).focus();
    await page.keyboard.type("g");
    await page.keyboard.type("o");
    await expect(page).toHaveURL(/\/sample\/api$/);
    await expect(page.getByRole("textbox", { name: "Search this list" })).toHaveValue("go");
  });

  test("keyboard: ? opens the shortcut list and Escape closes it", async ({ page }) => {
    await open(page, "/sample/overview");
    await page.keyboard.press("Shift+?");
    const dialog = page.getByRole("dialog", { name: "Keyboard shortcuts" });
    await expect(dialog).toBeVisible();
    expect(await new AxeBuilder({ page }).include('[role="dialog"]').withTags(TAGS).analyze().then((r) => r.violations)).toEqual([]);
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
  });

  test("keyboard: [ and ] hide the sidebar and inspector, and the choice survives a reload", async ({ page }) => {
    await open(page, "/sample/overview");
    await page.keyboard.press("[");
    await expect(page.getByRole("complementary", { name: "Sidebar" })).toHaveCount(0);
    await page.keyboard.press("]");
    await expect(page.getByRole("complementary", { name: "Inspector" })).toHaveCount(0);
    await page.reload();
    await expect(page.getByRole("complementary", { name: "Sidebar" })).toHaveCount(0);
    await expect(page.getByRole("complementary", { name: "Inspector" })).toHaveCount(0);
    await page.keyboard.press("[");
    await expect(page.getByRole("complementary", { name: "Sidebar" })).toBeVisible();
  });

  test("keyboard: / focuses the sidebar search", async ({ page }) => {
    await open(page, "/sample/overview");
    await page.keyboard.press("/");
    await expect(page.getByRole("textbox", { name: "Search this list" })).toBeFocused();
  });

  test("sidebar resizes with the keyboard, is clamped, and is remembered", async ({ page }) => {
    await open(page, "/sample/overview");
    const sep = page.getByRole("separator", { name: "Resize sidebar" });
    await sep.focus();
    await expect(sep).toHaveAttribute("aria-valuenow", "240");
    await page.keyboard.press("ArrowRight");
    await expect(sep).toHaveAttribute("aria-valuenow", "256");
    await page.keyboard.press("End");
    await expect(sep).toHaveAttribute("aria-valuenow", "400");
    await page.keyboard.press("ArrowRight");
    await expect(sep).toHaveAttribute("aria-valuenow", "400");
    await page.keyboard.press("Home");
    await expect(sep).toHaveAttribute("aria-valuenow", "200");
    await page.keyboard.press("ArrowRight");
    await page.waitForTimeout(300);
    await page.reload();
    await expect(page.getByRole("separator", { name: "Resize sidebar" })).toHaveAttribute("aria-valuenow", "216");
  });

  test("sidebar resizes by dragging", async ({ page }) => {
    await open(page, "/sample/overview");
    const sep = page.getByRole("separator", { name: "Resize sidebar" });
    const box = (await sep.boundingBox())!;
    await page.mouse.move(box.x, box.y + 100);
    await page.mouse.down();
    await page.mouse.move(box.x + 60, box.y + 100, { steps: 4 });
    await page.mouse.up();
    await expect(sep).toHaveAttribute("aria-valuenow", "300");
  });

  test("density setting changes tree row height", async ({ page }) => {
    await open(page, "/sample/explore");
    const row = page.getByRole("treeitem").first();
    const h = async () => (await row.boundingBox())!.height;
    expect(await h()).toBeCloseTo(32, 0);
    await open(page, "/settings");
    await page.getByRole("radio", { name: "Compact" }).click();
    await open(page, "/sample/explore");
    expect(await h()).toBeCloseTo(28, 0);
    await open(page, "/settings");
    await page.getByRole("radio", { name: "Comfortable" }).click();
    await open(page, "/sample/explore");
    expect(await h()).toBeCloseTo(40, 0);
  });
});

test.describe("projects", () => {
  test.use({ viewport: DESKTOP });

  test("empty state, validation errors, add, open, remove with undo, and persistence", async ({ page }) => {
    await open(page, "/projects");
    await expect(page.getByText("No projects yet")).toBeVisible();
    expect(await scan(page)).toEqual([]);
    await expect(page).toHaveScreenshot("projects-empty.png");

    const input = page.getByRole("textbox", { name: "Repository" });
    await input.fill("not a repo");
    await page.getByRole("button", { name: "Add", exact: true }).click();
    await expect(page.getByText(/owner\/name/).first()).toBeVisible();
    await expect(input).toHaveAttribute("aria-invalid", "true");
    await input.fill("https://gitlab.com/o/r");
    await page.getByRole("button", { name: "Add", exact: true }).click();
    await expect(page.getByText("Only GitHub repositories")).toBeVisible();

    await input.fill("https://github.com/calcom/cal.com.git");
    await page.keyboard.press("Enter");
    await expect(page.getByRole("list", { name: "Your projects" }).getByText("calcom/cal.com")).toBeVisible();
    await expect(page.getByRole("list", { name: "Your projects" }).getByText("Not analyzed")).toBeVisible();
    await expect(page.getByText("Nothing was fetched.")).toBeVisible();
    await input.fill("calcom/Cal.com");
    await page.keyboard.press("Enter");
    await expect(page.getByText("already in your projects")).toBeVisible();

    await page.reload();
    await expect(page.getByRole("list", { name: "Your projects" }).getByText("calcom/cal.com")).toBeVisible();
    await expect(page).toHaveScreenshot("projects-list.png", { mask: [page.getByText(/^Added 20/)] });

    await page.getByRole("link", { name: "Open" }).click();
    await expect(page).toHaveURL(/\/p\/calcom--cal\.com\/overview$/);
    await expect(page.getByText("calcom/cal.com has not been analyzed")).toBeVisible();
    await expect(page.getByRole("list", { name: "Analysis pipeline" }).getByText("Not started")).toHaveCount(5);
    expect(await scan(page)).toEqual([]);
    await expect(page).toHaveScreenshot("project-overview-not-analyzed.png");

    await page.goto("/projects");
    await page.getByRole("button", { name: "Remove calcom/cal.com" }).click();
    await expect(page.getByText("No projects yet")).toBeVisible();
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(page.getByRole("list", { name: "Your projects" }).getByText("calcom/cal.com")).toBeVisible();
  });

  test("a project that is not in the list gets an honest not-found state", async ({ page }) => {
    await open(page, "/p/nobody--nothing/overview");
    await expect(page.getByText("This project is not in your list")).toBeVisible();
    expect(await scan(page)).toEqual([]);
  });

  test("an unknown workspace is a 404", async ({ page }) => {
    const res = await page.goto("/sample/billing");
    expect(res?.status()).toBe(404);
  });

  test("blocked browser storage: the app works and says changes are not kept", async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(window, "localStorage", {
        get() {
          throw new DOMException("blocked", "SecurityError");
        },
      });
    });
    await open(page, "/projects");
    await expect(page.getByRole("status").filter({ hasText: "blocking storage" }).first()).toBeVisible();
    await page.getByRole("textbox", { name: "Repository" }).fill("a/b");
    await page.keyboard.press("Enter");
    await expect(page.getByRole("list", { name: "Your projects" }).getByText("a/b")).toBeVisible();
  });

  test("corrupt stored data is ignored and reported", async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("sd.projects.v1", "{broken"));
    await open(page, "/projects");
    await expect(page.getByText("could not be read and was ignored")).toBeVisible();
    await expect(page.getByText("No projects yet")).toBeVisible();
  });

  test("settings page passes axe", async ({ page }) => {
    await open(page, "/settings");
    expect(await scan(page)).toEqual([]);
    await expect(page).toHaveScreenshot("settings.png");
  });
});

test.describe("phone shell", () => {
  test.use({ viewport: PHONE });

  test("the rail becomes a bottom tab bar, and nothing scrolls horizontally", async ({ page }) => {
    await open(page, "/sample/overview");
    const tabs = page.getByRole("navigation", { name: "Workspaces" });
    await expect(tabs).toBeVisible();
    await expect(tabs.getByRole("link")).toHaveCount(6);
    await expect(page.getByRole("complementary", { name: "Sidebar" })).toBeHidden();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
    expect(await scan(page)).toEqual([]);
    await expect(page).toHaveScreenshot("phone-overview.png");
    await tabs.getByRole("link", { name: "Data" }).click();
    await expect(page).toHaveURL(/\/sample\/data$/);
  });

  test("the sidebar opens as a sheet, picking an item closes it, and the inspector sheet shows the selection", async ({ page }) => {
    await open(page, "/sample/graph");
    const toggle = page.getByRole("button", { name: "Toggle sidebar" });
    await toggle.click();
    const sheet = page.getByRole("dialog", { name: "Sidebar" });
    await expect(sheet).toBeVisible();
    await expect(sheet).toHaveScreenshot("phone-sidebar-sheet.png");
    await sheet.getByRole("textbox", { name: "Search this list" }).fill("createInvoice");
    await sheet.getByRole("treeitem", { name: "createInvoice" }).click();
    await expect(sheet).toBeHidden();
    await page.getByRole("button", { name: "Toggle inspector" }).click();
    const inspector = page.getByRole("dialog", { name: "Inspector" });
    await expect(inspector.getByRole("heading", { name: "createInvoice" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(inspector).toBeHidden();
  });

  test("projects page passes axe on a phone", async ({ page }) => {
    await open(page, "/projects");
    expect(await scan(page)).toEqual([]);
  });
});
