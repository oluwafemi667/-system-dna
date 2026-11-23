import { workspaceByKey, type WorkspaceId } from "./nav";

export type ShortcutAction =
  | { type: "palette" }
  | { type: "go"; workspace: WorkspaceId }
  | { type: "toggle-sidebar" }
  | { type: "toggle-inspector" }
  | { type: "help" }
  | { type: "focus-search" }
  | { type: "clear" };

export interface KeyInput {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  /** True when the event came from a text field, select or contenteditable element. */
  typing: boolean;
  /** True when focus is inside a modal dialog. Most shortcuts are paused there. */
  inModal: boolean;
}

export interface ShortcutResult {
  action: ShortcutAction | null;
  /** Whether the caller should call preventDefault. */
  consumed: boolean;
}

export const GO_TIMEOUT_MS = 1000;

const NONE: ShortcutResult = { action: null, consumed: false };

/**
 * Keyboard model (design strategy section 6). `g` starts a "go to" sequence, and the next key
 * within a second chooses the workspace. Plain-key shortcuts never fire while typing, and almost
 * none fire inside a modal.
 */
export function createShortcutMachine(now: () => number = Date.now) {
  let armedAt: number | null = null;

  return function handle(e: KeyInput): ShortcutResult {
    const mod = e.ctrlKey || e.metaKey;
    if (mod && !e.altKey && e.key.toLowerCase() === "k") {
      armedAt = null;
      return { action: { type: "palette" }, consumed: true };
    }
    if (e.key === "Escape") {
      armedAt = null;
      // Inside a modal Escape belongs to the modal. Elsewhere it clears the selection.
      return e.inModal ? NONE : { action: { type: "clear" }, consumed: false };
    }
    if (e.typing || e.inModal || mod || e.altKey) {
      armedAt = null;
      return NONE;
    }

    if (armedAt !== null) {
      const fresh = now() - armedAt <= GO_TIMEOUT_MS;
      armedAt = null;
      if (fresh) {
        const target = workspaceByKey(e.key);
        if (target) return { action: { type: "go", workspace: target.id }, consumed: true };
        // Any other key cancels the sequence and is then treated as a normal key below.
      }
    }

    switch (e.key) {
      case "g":
        armedAt = now();
        return { action: null, consumed: true };
      case "?":
        return { action: { type: "help" }, consumed: true };
      case "[":
        return { action: { type: "toggle-sidebar" }, consumed: true };
      case "]":
        return { action: { type: "toggle-inspector" }, consumed: true };
      case "/":
        return { action: { type: "focus-search" }, consumed: true };
      default:
        return NONE;
    }
  };
}

export const SHORTCUT_HELP: ReadonlyArray<{ keys: string[]; description: string }> = [
  { keys: ["Ctrl or Cmd", "K"], description: "Open the command palette" },
  { keys: ["g", "o"], description: "Go to Overview" },
  { keys: ["g", "e"], description: "Go to Explore" },
  { keys: ["g", "g"], description: "Go to Graph" },
  { keys: ["g", "d"], description: "Go to Data" },
  { keys: ["g", "a"], description: "Go to API" },
  { keys: ["g", "i"], description: "Go to Impact" },
  { keys: ["["], description: "Show or hide the sidebar" },
  { keys: ["]"], description: "Show or hide the inspector" },
  { keys: ["/"], description: "Search within the sidebar" },
  { keys: ["Esc"], description: "Clear the selection" },
  { keys: ["?"], description: "Show this list" },
];
