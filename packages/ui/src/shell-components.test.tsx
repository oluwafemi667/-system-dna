import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Breadcrumb, CommandPalette, EmptyState, Select, Sheet, ToastProvider, Tree, useToast, visibleRows, type TreeNode } from "./index";

const nodes: TreeNode[] = [
  {
    id: "src",
    label: "src",
    kind: "folder",
    children: [
      { id: "src/api", label: "api", kind: "folder", children: [{ id: "src/api/users.ts", label: "users.ts", kind: "file" }] },
      { id: "src/index.ts", label: "index.ts", kind: "file" },
    ],
  },
  { id: "package.json", label: "package.json", kind: "file" },
];

function TreeHarness({ initial = [] as string[], onSelect = () => undefined }: { initial?: string[]; onSelect?: (n: TreeNode) => void }) {
  const [expanded, setExpanded] = useState(new Set(initial));
  const [sel, setSel] = useState<string | null>(null);
  return (
    <Tree
      label="Files"
      nodes={nodes}
      expanded={expanded}
      onExpandedChange={setExpanded}
      selectedId={sel}
      onSelect={(n) => {
        setSel(n.id);
        onSelect(n);
      }}
    />
  );
}

describe("Tree", () => {
  it("visibleRows only includes children of expanded folders, with levels and positions", () => {
    const rows = visibleRows(nodes, new Set(["src"]));
    expect(rows.map((r) => [r.node.id, r.level, r.posinset, r.setsize])).toEqual([
      ["src", 1, 1, 2],
      ["src/api", 2, 1, 2],
      ["src/index.ts", 2, 2, 2],
      ["package.json", 1, 2, 2],
    ]);
  });

  it("exposes tree semantics and a single tab stop", () => {
    render(<TreeHarness initial={["src"]} />);
    expect(screen.getByRole("tree", { name: "Files" })).toBeInTheDocument();
    const items = screen.getAllByRole("treeitem");
    expect(items).toHaveLength(4);
    expect(items.filter((i) => i.getAttribute("tabindex") === "0")).toHaveLength(1);
    expect(items[0]).toHaveAttribute("aria-expanded", "true");
    expect(items[2]).not.toHaveAttribute("aria-expanded");
    expect(items[1]).toHaveAttribute("aria-level", "2");
  });

  it("ArrowRight expands, then enters; ArrowLeft collapses, then goes to the parent", async () => {
    render(<TreeHarness />);
    const src = screen.getByRole("treeitem", { name: /src/ });
    src.focus();
    await userEvent.keyboard("{ArrowRight}");
    expect(src).toHaveAttribute("aria-expanded", "true");
    await userEvent.keyboard("{ArrowRight}");
    const api = screen.getByRole("treeitem", { name: /api/ });
    expect(api).toHaveFocus();
    await userEvent.keyboard("{ArrowLeft}");
    expect(src).toHaveFocus();
    await userEvent.keyboard("{ArrowLeft}");
    expect(src).toHaveAttribute("aria-expanded", "false");
  });

  it("Up, Down, Home and End move focus; Enter selects", async () => {
    const onSelect = vi.fn();
    render(<TreeHarness initial={["src"]} onSelect={onSelect} />);
    const items = screen.getAllByRole("treeitem");
    items[0]!.focus();
    await userEvent.keyboard("{ArrowDown}{ArrowDown}");
    expect(items[2]).toHaveFocus();
    await userEvent.keyboard("{End}");
    expect(items[3]).toHaveFocus();
    await userEvent.keyboard("{Home}");
    expect(items[0]).toHaveFocus();
    await userEvent.keyboard("{ArrowDown}{Enter}");
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ id: "src/api" }));
    expect(screen.getByRole("treeitem", { name: /api/ })).toHaveAttribute("aria-selected", "true");
  });

  it("typing a letter jumps to the next row that starts with it", async () => {
    render(<TreeHarness initial={["src"]} />);
    screen.getAllByRole("treeitem")[0]!.focus();
    await userEvent.keyboard("p");
    expect(screen.getByRole("treeitem", { name: /package.json/ })).toHaveFocus();
  });

  it("clicking a folder toggles it and selects it", async () => {
    const onSelect = vi.fn();
    render(<TreeHarness onSelect={onSelect} />);
    await userEvent.click(screen.getByRole("treeitem", { name: /src/ }));
    expect(screen.getByRole("treeitem", { name: /src/ })).toHaveAttribute("aria-expanded", "true");
    expect(onSelect).toHaveBeenCalledTimes(1);
  });
});

describe("Breadcrumb", () => {
  it("marks only the last item as the current page and links the rest", () => {
    render(<Breadcrumb items={[{ label: "Projects", href: "/projects" }, { label: "acme/billing", href: "/p/1" }, { label: "Graph" }]} />);
    expect(screen.getByRole("navigation", { name: "Breadcrumb" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Projects" })).toHaveAttribute("href", "/projects");
    expect(screen.getByText("Graph").closest("[aria-current]")).toHaveAttribute("aria-current", "page");
    expect(screen.queryByRole("link", { name: "Graph" })).not.toBeInTheDocument();
  });
});

function ToastButtons({ onUndo }: { onUndo?: () => void }) {
  const { toast } = useToast();
  return (
    <>
      <button onClick={() => toast({ title: "Saved" })}>plain</button>
      <button onClick={() => toast({ title: "Removed project", action: { label: "Undo", onAction: onUndo ?? (() => undefined) } })}>undo</button>
      <button onClick={() => toast({ title: "Could not save", tone: "danger" })}>error</button>
      <button onClick={() => toast({ title: "Stays", duration: 0 })}>sticky</button>
    </>
  );
}

describe("Toast", () => {
  afterEach(() => vi.useRealTimers());

  it("throws a clear error outside the provider", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(() => render(<ToastButtons />)).toThrow(/ToastProvider/);
    spy.mockRestore();
  });

  it("announces plain toasts as status and errors as alerts", async () => {
    render(
      <ToastProvider>
        <ToastButtons />
      </ToastProvider>,
    );
    await userEvent.click(screen.getByText("plain"));
    expect(screen.getByRole("status")).toHaveTextContent("Saved");
    await userEvent.click(screen.getByText("error"));
    expect(screen.getByRole("alert")).toHaveTextContent("Could not save");
  });

  it("dismisses automatically after its duration, but not when duration is 0", async () => {
    vi.useFakeTimers();
    render(
      <ToastProvider>
        <ToastButtons />
      </ToastProvider>,
    );
    act(() => screen.getByText("plain").click());
    act(() => screen.getByText("sticky").click());
    expect(screen.getAllByRole("status")).toHaveLength(2);
    act(() => void vi.advanceTimersByTime(5300));
    expect(screen.getAllByRole("status")).toHaveLength(1);
    expect(screen.getByRole("status")).toHaveTextContent("Stays");
    act(() => void vi.advanceTimersByTime(60_000));
    expect(screen.getByRole("status")).toHaveTextContent("Stays");
  });

  it("runs the undo action once and dismisses", async () => {
    const onUndo = vi.fn();
    render(
      <ToastProvider>
        <ToastButtons onUndo={onUndo} />
      </ToastProvider>,
    );
    await userEvent.click(screen.getByText("undo"));
    await userEvent.click(within(screen.getByRole("status")).getByRole("button", { name: "Undo" }));
    expect(onUndo).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("shows at most three toasts and can be dismissed by hand", async () => {
    render(
      <ToastProvider>
        <ToastButtons />
      </ToastProvider>,
    );
    for (let i = 0; i < 5; i++) await userEvent.click(screen.getByText("sticky"));
    expect(screen.getAllByRole("status")).toHaveLength(3);
    await userEvent.click(screen.getAllByRole("button", { name: "Dismiss notification" })[0]!);
    expect(screen.getAllByRole("status")).toHaveLength(2);
  });
});

describe("Sheet", () => {
  function SheetHarness({ side }: { side: "left" | "bottom" }) {
    const [open, setOpen] = useState(false);
    return (
      <>
        <button onClick={() => setOpen(true)}>open sheet</button>
        <Sheet open={open} onOpenChange={setOpen} side={side} title="Inspector" description="Details of the selected item">
          <p>content</p>
        </Sheet>
      </>
    );
  }

  it("opens, is named, closes with Escape and returns focus to the opener", async () => {
    render(<SheetHarness side="left" />);
    await userEvent.click(screen.getByText("open sheet"));
    expect(await screen.findByRole("dialog", { name: "Inspector" })).toHaveAccessibleDescription("Details of the selected item");
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByText("open sheet")).toHaveFocus();
  });

  it("the bottom sheet changes height with a button, and wraps around", async () => {
    render(<SheetHarness side="bottom" />);
    await userEvent.click(screen.getByText("open sheet"));
    const dialog = await screen.findByRole("dialog");
    expect(dialog.className).toContain("h-[55dvh]");
    await userEvent.click(screen.getByRole("button", { name: "Make panel taller" }));
    expect(dialog.className).toContain("h-[90dvh]");
    await userEvent.click(screen.getByRole("button", { name: "Make panel shorter" }));
    expect(dialog.className).toContain("h-[30dvh]");
  });
});

describe("CommandPalette", () => {
  function PaletteHarness({ onGo }: { onGo: (id: string) => void }) {
    const [open, setOpen] = useState(true);
    return (
      <CommandPalette
        open={open}
        onOpenChange={setOpen}
        groups={[
          { heading: "Go to", items: [{ id: "graph", label: "Graph", icon: "Network", shortcut: ["g", "g"], onSelect: () => onGo("graph") }] },
          { heading: "Entities", items: [{ id: "fn:createInvoice", label: "createInvoice", kind: "function", hint: "src/billing/invoice.ts", onSelect: () => onGo("fn") }] },
          { heading: "Empty group", items: [] },
        ]}
      />
    );
  }

  it("lists groups, hides empty ones, and shows type, name and path", async () => {
    render(<PaletteHarness onGo={() => undefined} />);
    expect(await screen.findByRole("dialog", { name: "Command palette" })).toBeInTheDocument();
    expect(screen.getByText("Go to")).toBeInTheDocument();
    expect(screen.queryByText("Empty group")).not.toBeInTheDocument();
    expect(screen.getByText("src/billing/invoice.ts")).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "Function" })).toBeInTheDocument();
  });

  it("filters as you type, and selects with Enter, closing the palette", async () => {
    const onGo = vi.fn();
    render(<PaletteHarness onGo={onGo} />);
    await userEvent.type(await screen.findByRole("combobox"), "invoice");
    expect(screen.queryByText("Graph")).not.toBeInTheDocument();
    await userEvent.keyboard("{Enter}");
    expect(onGo).toHaveBeenCalledWith("fn");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("returns focus to the element that had it before the palette opened", async () => {
    function Opener() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button onClick={() => setOpen(true)}>focus me</button>
          <CommandPalette open={open} onOpenChange={setOpen} groups={[]} />
        </>
      );
    }
    render(<Opener />);
    await userEvent.click(screen.getByText("focus me"));
    await screen.findByRole("dialog");
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByText("focus me")).toHaveFocus();
  });

  it("says so when nothing matches", async () => {
    render(<PaletteHarness onGo={() => undefined} />);
    await userEvent.type(await screen.findByRole("combobox"), "zzzzqq");
    expect(await screen.findByText("Nothing matches.")).toBeInTheDocument();
  });
});

describe("EmptyState heading level", () => {
  it("defaults to h3 and can be placed in the page outline", () => {
    const { rerender } = render(<EmptyState icon="Folders" title="Nothing here" />);
    expect(screen.getByRole("heading", { level: 3, name: "Nothing here" })).toBeTruthy();
    rerender(<EmptyState icon="Folders" title="Nothing here" headingLevel={1} />);
    expect(screen.getByRole("heading", { level: 1, name: "Nothing here" })).toBeTruthy();
    rerender(<EmptyState icon="Folders" title="Nothing here" headingLevel={2} />);
    expect(screen.getByRole("heading", { level: 2 })).toBeTruthy();
  });
});

describe("Select accessible name", () => {
  it("can be named without a visible label", () => {
    render(<Select value="a" options={[{ value: "a", label: "Alpha" }]} label="Project" />);
    expect(screen.getByRole("combobox", { name: "Project" })).toBeTruthy();
  });
});

describe("ToastProvider landmark", () => {
  it("lists notifications inside a labeled region", async () => {
    function Fire() {
      const { toast } = useToast();
      return <button onClick={() => toast({ title: "Saved" })}>fire</button>;
    }
    render(
      <ToastProvider>
        <Fire />
      </ToastProvider>,
    );
    await userEvent.click(screen.getByText("fire"));
    const region = screen.getByRole("region", { name: "Notifications" });
    expect(within(region).getByText("Saved")).toBeTruthy();
  });
});
