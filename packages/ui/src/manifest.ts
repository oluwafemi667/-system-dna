/**
 * State coverage manifest. Every component declares the states it can be in. The /design page must
 * render an example for each declared state (marked with data-demo-component and data-demo-state),
 * and a test fails if one is missing or if an example exists for an undeclared state.
 */
export const stateManifest = {
  Button: ["default", "hover", "focus", "active", "disabled", "loading"],
  IconButton: ["default", "hover", "focus", "active", "disabled", "selected"],
  Input: ["default", "hover", "focus", "disabled", "error"],
  Select: ["default", "hover", "focus", "disabled", "error"],
  Checkbox: ["default", "checked", "indeterminate", "focus", "disabled"],
  Switch: ["default", "checked", "focus", "disabled"],
  Slider: ["default", "hover", "focus", "disabled"],
  SegmentedControl: ["default", "hover", "focus", "selected"],
  Badge: ["neutral", "ok", "warn", "danger", "info", "accent"],
  Tag: ["default", "removable"],
  Kbd: ["default"],
  Separator: ["horizontal", "vertical"],
  StatusDot: ["idle", "running", "ok", "warn", "failed"],
  TierBadge: ["resolved", "inferred", "unresolved"],
  NodeGlyph: ["module", "function", "service", "route", "table", "external"],
  EntityChip: ["default", "selected"],
  PathLabel: ["default"],
  SourceRef: ["default", "link", "hover", "focus"],
  KeyValueList: ["default"],
  CodeBlock: ["default", "highlighted", "focus"],
  StatTable: ["default"],
  StageStrip: ["pending", "running", "complete", "failed"],
  Skeleton: ["default"],
  EmptyState: ["default"],
  ErrorState: ["default"],
  InlineProgress: ["determinate", "indeterminate"],
  Tooltip: ["open"],
  Popover: ["open"],
  DropdownMenu: ["open"],
  Tabs: ["default", "hover", "focus", "selected", "disabled"],
  Tree: ["default", "hover", "focus", "selected", "expanded", "collapsed"],
  Breadcrumb: ["default", "link", "hover", "focus"],
  Toast: ["neutral", "ok", "danger", "with-action"],
} as const;

/**
 * States that cannot be shown permanently on a page because they are modal (an open dialog or select
 * locks the rest of the page). They are exercised by the Playwright flows instead, and that suite
 * must cover every entry here.
 */
export const interactiveStates = {
  Select: ["open"],
  Dialog: ["open"],
  Sheet: ["open"],
  CommandPalette: ["open"],
} as const;

export type ComponentName = keyof typeof stateManifest;

/** Components in the design strategy that are deliberately not in M1, with the milestone that adds them. */
export const deferred = {
  DataTable: "M7 (first screen that needs a virtualized table)",
  ContextMenu: "M6 (graph nodes)",
  GraphCanvas: "M6",
  GraphLegend: "M6",
  Minimap: "M6",
  Inspector: "M7",
  ImpactList: "M7",
  SchemaTable: "M9 (cut)",
  EndpointRow: "M9 (cut)",
  CitationChip: "M10 (cut)",
} as const;
