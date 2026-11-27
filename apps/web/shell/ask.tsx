"use client";

import { Button, Input, SourceRef } from "@system-dna/ui";
import { useState } from "react";
import type { Entity } from "./entities";

type Cite = { n: number; file?: string; startLine?: number };
type State =
  | { s: "idle" }
  | { s: "busy" }
  | { s: "answer"; answer: string; citations: Cite[]; used: number }
  | { s: "note"; text: string };

/** Asks the evidence-grounded assistant about the selected entity. Answers are shown only with their citations. */
export function AskPanel({ analysisId, entity }: { analysisId: string; entity: Entity }) {
  const [q, setQ] = useState(`What does ${entity.name} do and what does it connect to?`);
  const [state, setState] = useState<State>({ s: "idle" });

  const submit = async (): Promise<void> => {
    setState({ s: "busy" });
    try {
      const res = await fetch(`/api/a/${encodeURIComponent(analysisId)}/ask`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ question: q, focusId: entity.id }) });
      const j = (await res.json()) as { status?: string; answer?: string; citations?: Cite[]; usedEvidence?: number; message?: string; error?: string };
      if (j.status === "answered" && j.answer) setState({ s: "answer", answer: j.answer, citations: j.citations ?? [], used: j.usedEvidence ?? 0 });
      else if (j.status === "insufficient_evidence") setState({ s: "note", text: j.message ?? "The stored evidence does not answer this." });
      else if (j.error === "assistant_not_configured") setState({ s: "note", text: "The assistant is not configured on this deployment (no model key). Nothing was sent anywhere." });
      else if (j.error === "rate_limited") setState({ s: "note", text: "Too many questions. Wait a minute and try again." });
      else setState({ s: "note", text: "The assistant could not answer right now." });
    } catch {
      setState({ s: "note", text: "The assistant could not be reached." });
    }
  };

  return (
    <section aria-label="Ask about this" className="flex flex-col gap-2">
      <h3 className="text-meta font-medium text-text-2">Ask about this</h3>
      <Input aria-label="Question" value={q} maxLength={500} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === "Enter" && state.s !== "busy" && void submit()} />
      <div>
        <Button size="sm" icon="Info" disabled={state.s === "busy" || q.trim().length === 0} onClick={() => void submit()}>
          {state.s === "busy" ? "Asking" : "Ask"}
        </Button>
      </div>
      <div role="status" aria-live="polite" className="flex flex-col gap-2">
        {state.s === "note" ? <p className="text-meta text-text-2">{state.text}</p> : null}
        {state.s === "answer" ? (
          <>
            <p className="whitespace-pre-wrap break-words text-ui text-text-1">{state.answer}</p>
            <ul className="flex flex-col gap-1">
              {state.citations.map((c) => (
                <li key={c.n} className="flex items-center gap-2 text-meta text-text-2">
                  <span className="font-mono">[{c.n}]</span>
                  {c.file ? <SourceRef path={c.file} {...(c.startLine ? { line: c.startLine } : {})} /> : <span>entity record</span>}
                </li>
              ))}
            </ul>
            <p className="text-meta text-text-3">Generated from {state.used} stored evidence items. Check each citation against the source.</p>
          </>
        ) : null}
      </div>
    </section>
  );
}
