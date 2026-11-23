import { performance } from "node:perf_hooks";

export interface Measurement<T> {
  value: T;
  wallMs: number;
  /** Process peak resident set size after the run, in MB. It is a process high-water mark, not a delta. */
  peakRssMb: number;
  heapUsedDeltaMb: number;
}

/** Wall time plus memory for one async or sync unit of work. */
export async function measure<T>(fn: () => T | Promise<T>): Promise<Measurement<T>> {
  const heapBefore = process.memoryUsage().heapUsed;
  const start = performance.now();
  const value = await fn();
  const wallMs = performance.now() - start;
  const heapAfter = process.memoryUsage().heapUsed;
  return {
    value,
    wallMs,
    // resourceUsage().maxRSS is reported in kilobytes on Linux.
    peakRssMb: process.resourceUsage().maxRSS / 1024,
    heapUsedDeltaMb: (heapAfter - heapBefore) / (1024 * 1024),
  };
}

/** Compare a measurement to a budget. Returns the breaches, empty when within budget. */
export function checkBudget(
  actual: { wallMs: number; peakRssMb: number },
  budget: { maxWallMs?: number; maxPeakRssMb?: number },
): string[] {
  const out: string[] = [];
  if (budget.maxWallMs !== undefined && actual.wallMs > budget.maxWallMs) {
    out.push(`wall time ${actual.wallMs.toFixed(0)} ms exceeds budget ${budget.maxWallMs} ms`);
  }
  if (budget.maxPeakRssMb !== undefined && actual.peakRssMb > budget.maxPeakRssMb) {
    out.push(`peak RSS ${actual.peakRssMb.toFixed(0)} MB exceeds budget ${budget.maxPeakRssMb} MB`);
  }
  return out;
}
