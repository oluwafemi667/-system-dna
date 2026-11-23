"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Button, IconButton } from "./button";
import { Icon, type IconName } from "./icon";
import { cn } from "./utils";

export type ToastTone = "neutral" | "ok" | "danger";

export interface ToastInput {
  title: string;
  description?: string;
  tone?: ToastTone;
  /** For reversible actions. Choosing it dismisses the toast. */
  action?: { label: string; onAction: () => void };
  /** Milliseconds. Toasts with an action stay longer by default. Pass 0 to keep until dismissed. */
  duration?: number;
}

interface ToastItem extends ToastInput {
  id: number;
}

const ToastContext = createContext<{ toast: (t: ToastInput) => number; dismiss: (id: number) => void } | null>(null);

export function useToast() {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error("useToast must be used inside <ToastProvider>");
  return ctx;
}

const MAX_VISIBLE = 3;
const toneIcon: Record<ToastTone, IconName> = { neutral: "Info", ok: "Check", danger: "CircleAlert" };
const toneColor: Record<ToastTone, string> = { neutral: "text-text-2", ok: "text-ok", danger: "text-danger" };

/** The toast itself, without any timing. The reference page renders this to show every tone. */
export function ToastCard({
  item,
  onDismiss,
  onPause,
}: {
  item: ToastInput & { id?: number };
  onDismiss?: () => void;
  onPause?: (paused: boolean) => void;
}) {
  const tone = item.tone ?? "neutral";
  return (
    <div
      // Errors interrupt. Everything else waits its turn.
      role={tone === "danger" ? "alert" : "status"}
      onMouseEnter={() => onPause?.(true)}
      onMouseLeave={() => onPause?.(false)}
      onFocus={() => onPause?.(true)}
      onBlur={() => onPause?.(false)}
      className="pointer-events-auto flex w-80 max-w-[calc(100vw-32px)] items-start gap-3 rounded-panel border border-line-2 bg-bg-2 p-3 shadow-floating"
    >
      <span className={cn("mt-1", toneColor[tone])}>
        <Icon name={toneIcon[tone]} size={14} />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <p className="text-ui text-text-1">{item.title}</p>
        {item.description ? <p className="text-meta text-text-2">{item.description}</p> : null}
        {item.action ? (
          <div>
            <Button
              size="sm"
              variant="secondary"
              icon="Undo2"
              onClick={() => {
                item.action?.onAction();
                onDismiss?.();
              }}
            >
              {item.action.label}
            </Button>
          </div>
        ) : null}
      </div>
      <IconButton icon="X" label="Dismiss notification" size="sm" onClick={() => onDismiss?.()} />
    </div>
  );
}

function ToastView({ item, onDismiss }: { item: ToastItem; onDismiss: (id: number) => void }) {
  const duration = item.duration ?? (item.action ? 8000 : 5000);
  const paused = useRef(false);
  useEffect(() => {
    if (duration === 0) return;
    let remaining = duration;
    let last = Date.now();
    const t = setInterval(() => {
      const now = Date.now();
      if (!paused.current) remaining -= now - last;
      last = now;
      if (remaining <= 0) onDismiss(item.id);
    }, 100);
    return () => clearInterval(t);
  }, [duration, item.id, onDismiss]);
  return (
    <li>
      <ToastCard item={item} onDismiss={() => onDismiss(item.id)} onPause={(p) => (paused.current = p)} />
    </li>
  );
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const next = useRef(1);
  const dismiss = useCallback((id: number) => setItems((l) => l.filter((t) => t.id !== id)), []);
  const toast = useCallback((t: ToastInput) => {
    const id = next.current++;
    setItems((l) => [...l, { ...t, id }].slice(-MAX_VISIBLE));
    return id;
  }, []);
  const value = useMemo(() => ({ toast, dismiss }), [toast, dismiss]);
  return (
    <ToastContext.Provider value={value}>
      {children}
      <div role="region" aria-label="Notifications" className="pointer-events-none fixed right-4 bottom-12 z-50">
        <ol className="flex flex-col gap-2">
          {items.map((t) => (
            <ToastView key={t.id} item={t} onDismiss={dismiss} />
          ))}
        </ol>
      </div>
    </ToastContext.Provider>
  );
}
