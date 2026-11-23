/** SYSTEM DNA wordmark with the pair glyph: two short parallel strokes, offset like a base pair, joined by one crossbar. */
export function Wordmark({ className }: { className?: string }) {
  return (
    <span className={`inline-flex items-center gap-2 ${className ?? ""}`}>
      <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden className="text-accent">
        <path d="M5 1.5v8M11 6.5v8M5 8h6" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      </svg>
      <span className="text-ui font-semibold tracking-[0.12em] text-text-1">SYSTEM</span>
      <span aria-hidden className="h-3.5 w-px bg-line-2" />
      <span className="text-ui font-semibold tracking-[0.12em] text-text-1">DNA</span>
    </span>
  );
}
