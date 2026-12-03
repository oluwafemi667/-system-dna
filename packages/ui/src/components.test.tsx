import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import {
  Badge,
  Button,
  Checkbox,
  CodeBlock,
  Dialog,
  DropdownMenu,
  EmptyState,
  EntityChip,
  ErrorState,
  Field,
  Icon,
  IconButton,
  InlineProgress,
  Input,
  KeyValueList,
  NodeGlyph,
  PathLabel,
  Popover,
  SegmentedControl,
  Select,
  Slider,
  SourceRef,
  StageStrip,
  StatTable,
  StatusDot,
  Switch,
  Tabs,
  Tag,
  TierBadge,
  Tooltip,
  TooltipProvider,
} from "./index";

describe("Icon", () => {
  it("is hidden from assistive tech unless it has a label", () => {
    const { container, rerender } = render(<Icon name="Search" />);
    expect(container.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
    rerender(<Icon name="Search" label="Search" />);
    expect(screen.getByRole("img", { name: "Search" })).toBeInTheDocument();
  });

  it("uses a 1.5 stroke and only the allowed sizes", () => {
    const { container } = render(<Icon name="Check" size={20} />);
    const svg = container.querySelector("svg");
    expect(svg).toHaveAttribute("stroke-width", "1.5");
    expect(svg).toHaveAttribute("width", "20");
  });
});

describe("Button", () => {
  it("fires onClick and defaults to type=button so it never submits a form by accident", async () => {
    const onClick = vi.fn();
    render(<Button onClick={onClick}>Run</Button>);
    const b = screen.getByRole("button", { name: "Run" });
    expect(b).toHaveAttribute("type", "button");
    await userEvent.click(b);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("is disabled and aria-busy while loading, and does not fire", async () => {
    const onClick = vi.fn();
    render(
      <Button loading onClick={onClick}>
        Analyze
      </Button>,
    );
    const b = screen.getByRole("button", { name: "Analyze" });
    expect(b).toBeDisabled();
    expect(b).toHaveAttribute("aria-busy", "true");
    await userEvent.click(b);
    expect(onClick).not.toHaveBeenCalled();
  });

  it("renders its child with button styling when asChild", () => {
    render(
      <Button asChild>
        <a href="/design">Design</a>
      </Button>,
    );
    const link = screen.getByRole("link", { name: "Design" });
    expect(link).toHaveAttribute("href", "/design");
    expect(link.className).toContain("rounded-control");
  });

  it("IconButton exposes its label and pressed state", () => {
    render(<IconButton icon="Search" label="Search files" active />);
    const b = screen.getByRole("button", { name: "Search files" });
    expect(b).toHaveAttribute("aria-pressed", "true");
  });
});

describe("Field and Input", () => {
  it("connects label, hint and error to the control", () => {
    render(
      <Field label="Repository" error="Not found">
        {({ id, describedBy, invalid }) => <Input id={id} aria-describedby={describedBy} invalid={invalid} />}
      </Field>,
    );
    const input = screen.getByLabelText("Repository");
    expect(input).toHaveAttribute("aria-invalid", "true");
    const describedBy = input.getAttribute("aria-describedby");
    expect(describedBy).toBeTruthy();
    expect(document.getElementById(describedBy!)).toHaveTextContent("Not found");
  });

  it("shows the hint when there is no error", () => {
    render(
      <Field label="Branch" hint="Defaults to main">
        {({ id, describedBy }) => <Input id={id} aria-describedby={describedBy} />}
      </Field>,
    );
    const input = screen.getByLabelText("Branch");
    expect(input).not.toHaveAttribute("aria-invalid");
    expect(document.getElementById(input.getAttribute("aria-describedby")!)).toHaveTextContent("Defaults to main");
  });
});

describe("Checkbox, Switch, SegmentedControl, Slider", () => {
  it("Checkbox toggles through its label", async () => {
    function T() {
      const [c, setC] = useState<boolean | "indeterminate">(false);
      return <Checkbox checked={c} onCheckedChange={setC} label="Hide external" />;
    }
    render(<T />);
    const box = screen.getByRole("checkbox", { name: "Hide external" });
    expect(box).toHaveAttribute("aria-checked", "false");
    await userEvent.click(screen.getByText("Hide external"));
    expect(box).toHaveAttribute("aria-checked", "true");
  });

  it("Checkbox reports the indeterminate state", () => {
    render(<Checkbox checked="indeterminate" label="Some" />);
    expect(screen.getByRole("checkbox", { name: "Some" })).toHaveAttribute("aria-checked", "mixed");
  });

  it("Switch toggles with the keyboard", async () => {
    function T() {
      const [on, setOn] = useState(false);
      return <Switch checked={on} onCheckedChange={setOn} label="Include tests" />;
    }
    render(<T />);
    const sw = screen.getByRole("switch", { name: "Include tests" });
    sw.focus();
    await userEvent.keyboard(" ");
    expect(sw).toHaveAttribute("aria-checked", "true");
  });

  it("SegmentedControl keeps a value when the active item is pressed again", async () => {
    const onChange = vi.fn();
    function T() {
      const [v, setV] = useState<"a" | "b">("a");
      return (
        <SegmentedControl
          label="Direction"
          value={v}
          onValueChange={(n) => {
            onChange(n);
            setV(n);
          }}
          options={[
            { value: "a", label: "Upstream" },
            { value: "b", label: "Downstream" },
          ]}
        />
      );
    }
    render(<T />);
    await userEvent.click(screen.getByRole("radio", { name: "Upstream" }));
    expect(onChange).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("radio", { name: "Downstream" }));
    expect(onChange).toHaveBeenCalledWith("b");
  });

  it("Slider changes with arrow keys and respects its bounds", async () => {
    function T() {
      const [v, setV] = useState(2);
      return <Slider label="Depth" min={1} max={4} value={v} onValueChange={setV} />;
    }
    render(<T />);
    const thumb = screen.getByRole("slider", { name: "Depth" });
    thumb.focus();
    await userEvent.keyboard("{ArrowRight}{ArrowRight}{ArrowRight}");
    expect(thumb).toHaveAttribute("aria-valuenow", "4");
    await userEvent.keyboard("{Home}");
    expect(thumb).toHaveAttribute("aria-valuenow", "1");
  });
});

describe("Select", () => {
  it("opens, selects an option and reports it", async () => {
    const onChange = vi.fn();
    render(
      <Select
        value={undefined}
        onValueChange={onChange}
        placeholder="Choose a branch"
        options={[
          { value: "main", label: "main" },
          { value: "dev", label: "dev" },
        ]}
      />,
    );
    await userEvent.click(screen.getByRole("combobox"));
    await userEvent.click(await screen.findByRole("option", { name: "dev" }));
    expect(onChange).toHaveBeenCalledWith("dev");
  });
});

describe("overlays", () => {
  it("Dialog opens from its trigger, is named and described, and closes with Escape", async () => {
    render(<Dialog trigger={<Button>Delete project</Button>} title="Delete project" description="This removes all analysis data." />);
    await userEvent.click(screen.getByRole("button", { name: "Delete project" }));
    const dialog = await screen.findByRole("dialog", { name: "Delete project" });
    expect(dialog).toHaveAccessibleDescription("This removes all analysis data.");
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Delete project" })).toHaveFocus();
  });

  it("DropdownMenu runs the selected item", async () => {
    const onSelect = vi.fn();
    render(<DropdownMenu trigger={<Button>Actions</Button>} items={[{ label: "Copy path", onSelect }, { label: "Remove", danger: true }]} />);
    await userEvent.click(screen.getByRole("button", { name: "Actions" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Copy path" }));
    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  it("Popover opens and closes", async () => {
    render(<Popover label="Details panel" trigger={<Button>Info</Button>}>Details</Popover>);
    await userEvent.click(screen.getByRole("button", { name: "Info" }));
    expect(await screen.findByRole("dialog", { name: "Details panel" })).toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByText("Details")).not.toBeInTheDocument();
  });

  it("Tooltip appears on keyboard focus, not only on hover", async () => {
    render(
      <TooltipProvider>
        <Tooltip content="Fit to view">
          <IconButton icon="Target" label="Fit" />
        </Tooltip>
      </TooltipProvider>,
    );
    await userEvent.tab();
    expect((await screen.findAllByText("Fit to view")).length).toBeGreaterThan(0);
  });

  it("Tabs switch with arrow keys and skip disabled tabs", async () => {
    function T() {
      const [v, setV] = useState("one");
      return (
        <Tabs
          label="Sections"
          value={v}
          onValueChange={setV}
          tabs={[
            { value: "one", label: "One", content: "First" },
            { value: "two", label: "Two", content: "Second", disabled: true },
            { value: "three", label: "Three", content: "Third" },
          ]}
        />
      );
    }
    render(<T />);
    screen.getByRole("tab", { name: "One" }).focus();
    await userEvent.keyboard("{ArrowRight}");
    expect(screen.getByRole("tab", { name: "Three" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByText("Third")).toBeInTheDocument();
  });
});

describe("data display", () => {
  it("StatusDot has an accessible name for every status, so it never relies on color", () => {
    const names = { idle: "Not started", running: "Running", ok: "Done", warn: "Done with warnings", failed: "Failed" } as const;
    for (const [status, name] of Object.entries(names)) {
      const { unmount } = render(<StatusDot status={status as keyof typeof names} />);
      expect(screen.getByRole("img", { name })).toBeInTheDocument();
      unmount();
    }
  });

  it("TierBadge draws a different line style per tier", () => {
    const dash = (tier: "resolved" | "inferred" | "unresolved") => {
      const { container, unmount } = render(<TierBadge tier={tier} />);
      const v = container.querySelector("line")?.getAttribute("stroke-dasharray") ?? null;
      unmount();
      return v;
    };
    expect(dash("resolved")).toBeNull();
    expect(dash("inferred")).toBe("4 3");
    expect(dash("unresolved")).toBe("1 3");
  });

  it("TierBadge compact keeps the label for screen readers", () => {
    render(<TierBadge tier="inferred" compact />);
    expect(screen.getByText("Inferred")).toHaveClass("sr-only");
  });

  it("NodeGlyph has a distinct accessible name and shape per kind", () => {
    const shapes = new Set<string>();
    const kinds = ["module", "function", "service", "route", "table", "external", "type", "variable"] as const;
    for (const kind of kinds) {
      const { container, unmount } = render(<NodeGlyph kind={kind} />);
      expect(screen.getByRole("img")).toHaveAttribute("aria-label");
      shapes.add(container.querySelector("svg")!.innerHTML);
      unmount();
    }
    expect(shapes.size).toBe(kinds.length);
  });

  it("PathLabel separates directory and file name and keeps the full path in the title", () => {
    render(<PathLabel path="src/server/billing/invoice.ts" />);
    expect(screen.getByText("invoice.ts")).toBeInTheDocument();
    expect(screen.getByText("src/server/billing/")).toBeInTheDocument();
    expect(screen.getByTitle("src/server/billing/invoice.ts")).toBeInTheDocument();
  });

  it("SourceRef links to the location when given an href", () => {
    render(<SourceRef path="a/b.ts" line={42} href="/p/x/code?file=a/b.ts#L42" />);
    const link = screen.getByRole("link");
    expect(link).toHaveAttribute("href", "/p/x/code?file=a/b.ts#L42");
    expect(link).toHaveTextContent(":42");
  });

  it("EntityChip, Badge, Tag and KeyValueList render their content", async () => {
    const onRemove = vi.fn();
    render(
      <>
        <EntityChip kind="function" name="createInvoice" />
        <Badge tone="warn">Inferred</Badge>
        <Tag onRemove={onRemove} removeLabel="Remove api">
          api
        </Tag>
        <KeyValueList items={[{ label: "Callers", value: "14", mono: true }]} />
      </>,
    );
    expect(screen.getByText("createInvoice")).toBeInTheDocument();
    expect(screen.getByText("Inferred")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Remove api" }));
    expect(onRemove).toHaveBeenCalled();
    expect(screen.getByText("Callers").tagName).toBe("DT");
  });

  it("CodeBlock numbers lines from startLine and marks the highlighted one", () => {
    render(<CodeBlock label="invoice.ts" code={"a\nb\nc"} startLine={10} highlightLine={11} />);
    expect(screen.getByText("10")).toBeInTheDocument();
    expect(screen.getByText("12")).toBeInTheDocument();
    expect(screen.getByText("11").parentElement?.className).toContain("bg-accent-dim");
    // Text on the accent-dim fill must stay readable: only text-1 clears 4.5:1 there.
    expect(screen.getByText("11").className).toContain("text-text-1");
    expect(screen.getByText("10").className).toContain("text-text-3");
    expect(screen.getByLabelText("invoice.ts")).toHaveAttribute("tabindex", "0");
  });

  it("StatTable is a real table with row headers", () => {
    render(<StatTable caption="Inventory" rows={[{ label: "Files", value: 120, detail: "2 skipped" }]} />);
    const table = screen.getByRole("table", { name: "Inventory" });
    expect(within(table).getByRole("rowheader", { name: "Files" })).toBeInTheDocument();
    expect(within(table).getByText("120")).toBeInTheDocument();
  });

  it("StageStrip marks the running stage as current and shows a failure message", () => {
    render(
      <StageStrip
        label="Pipeline"
        stages={[
          { name: "Fetch", status: "ok", detail: "1 archive" },
          { name: "Parse", status: "running" },
          { name: "Resolve", status: "failed", detail: "tsconfig.json not found" },
        ]}
      />,
    );
    const items = screen.getAllByRole("listitem");
    expect(items[1]).toHaveAttribute("aria-current", "step");
    expect(items[0]).not.toHaveAttribute("aria-current");
    expect(screen.getByText("tsconfig.json not found")).toHaveClass("text-danger");
  });
});

describe("feedback", () => {
  it("EmptyState gives a title, a fact and an action", () => {
    render(
      <EmptyState icon="Database" title="No tables found" action={<Button>Add migrations</Button>}>
        No SQL migration files were found in this repository.
      </EmptyState>,
    );
    expect(screen.getByRole("heading", { name: "No tables found" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add migrations" })).toBeInTheDocument();
  });

  it("ErrorState is announced as an alert and shows where it failed", () => {
    render(
      <ErrorState title="Analysis failed" where="src/a.ts:12" action={<Button>Retry</Button>}>
        The file could not be parsed.
      </ErrorState>,
    );
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("src/a.ts:12");
    expect(within(alert).getByRole("button", { name: "Retry" })).toBeInTheDocument();
  });

  it("InlineProgress clamps determinate values and omits aria-valuenow when indeterminate", () => {
    const { rerender } = render(<InlineProgress label="Parsing" value={140} />);
    expect(screen.getByRole("progressbar", { name: "Parsing" })).toHaveAttribute("aria-valuenow", "100");
    rerender(<InlineProgress label="Parsing" value={-5} />);
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "0");
    rerender(<InlineProgress label="Parsing" />);
    expect(screen.getByRole("progressbar")).not.toHaveAttribute("aria-valuenow");
  });
});
