/**
 * Cost model skeleton (spec section 18, M0 exit criterion "cost dashboard and budget alarms skeleton").
 *
 * Every price below was read from the provider's own page on PRICES_AS_OF and is in USD.
 * Prices change: re-verify before any decision that depends on them. docs/cost-and-accounts.md
 * lists the source page for each.
 */

export const PRICES_AS_OF = "2026-11-21";

const SECONDS_PER_MONTH = 30 * 24 * 60 * 60;

/** Fly.io Machine presets, monthly price for continuous running in the cheapest regions. */
export const FLY_MACHINE_MONTHLY_USD = {
  "shared-cpu-1x-256mb": 2.19,
  "shared-cpu-1x-512mb": 3.69,
  "shared-cpu-1x-1gb": 6.7,
  "shared-cpu-2x-2gb": 13.39,
  "performance-1x-2gb": 33,
  "performance-2x-4gb": 66,
} as const;
export type FlyPreset = keyof typeof FLY_MACHINE_MONTHLY_USD;

/** Additional RAM beyond a preset, per GB per month. */
export const FLY_EXTRA_RAM_USD_PER_GB_MONTH = 6;

/** Gemini paid-tier text prices, USD per 1M tokens (standard tier). */
export const GEMINI_USD_PER_MILLION_TOKENS = {
  "gemini-3.5-flash": { input: 1.5, output: 9 },
  "gemini-3.1-flash-lite": { input: 0.25, output: 1.5 },
  "gemini-3.1-pro-preview": { input: 2, output: 12 },
  "gemini-2.5-flash": { input: 0.3, output: 2.5 },
  "gemini-2.5-flash-lite": { input: 0.1, output: 0.4 },
} as const;
export type GeminiModel = keyof typeof GEMINI_USD_PER_MILLION_TOKENS;

function assertNonNegative(name: string, value: number): void {
  if (!Number.isFinite(value) || value < 0) {
    throw new RangeError(`${name} must be a finite number >= 0, got ${value}`);
  }
}

/** Fly bills Machines per second while running. */
export function flyJobCostUsd(args: { preset: FlyPreset; extraRamGb?: number; seconds: number }): number {
  const extra = args.extraRamGb ?? 0;
  assertNonNegative("seconds", args.seconds);
  assertNonNegative("extraRamGb", extra);
  const monthly = FLY_MACHINE_MONTHLY_USD[args.preset] + extra * FLY_EXTRA_RAM_USD_PER_GB_MONTH;
  return (monthly / SECONDS_PER_MONTH) * args.seconds;
}

export function geminiCostUsd(args: { model: GeminiModel; inputTokens: number; outputTokens: number }): number {
  assertNonNegative("inputTokens", args.inputTokens);
  assertNonNegative("outputTokens", args.outputTokens);
  const price = GEMINI_USD_PER_MILLION_TOKENS[args.model];
  return (args.inputTokens * price.input + args.outputTokens * price.output) / 1_000_000;
}

/** One AI answer = one generation call plus one verification call (spec 10.2). */
export function aiAnswerCostUsd(args: {
  model: GeminiModel;
  verifierModel?: GeminiModel;
  contextTokens: number;
  answerTokens: number;
  verifierInputTokens: number;
  verifierOutputTokens: number;
}): number {
  const generation = geminiCostUsd({
    model: args.model,
    inputTokens: args.contextTokens,
    outputTokens: args.answerTokens,
  });
  const verification = geminiCostUsd({
    model: args.verifierModel ?? args.model,
    inputTokens: args.verifierInputTokens,
    outputTokens: args.verifierOutputTokens,
  });
  return generation + verification;
}

export type BudgetLevel = "ok" | "notice" | "warning" | "exceeded";

export interface BudgetStatus {
  level: BudgetLevel;
  /** spent / limit, or Infinity when the limit is 0 and anything was spent. */
  ratio: number;
  remainingUsd: number;
}

/**
 * Budget alarm evaluator. Thresholds are fractions of the limit, ascending.
 * Default: notice at 50 percent, warning at 80 percent, exceeded at 100 percent.
 */
export function evaluateBudget(
  spentUsd: number,
  limitUsd: number,
  thresholds: { notice: number; warning: number } = { notice: 0.5, warning: 0.8 },
): BudgetStatus {
  assertNonNegative("spentUsd", spentUsd);
  assertNonNegative("limitUsd", limitUsd);
  if (!(thresholds.notice > 0 && thresholds.notice < thresholds.warning && thresholds.warning < 1)) {
    throw new RangeError("thresholds must satisfy 0 < notice < warning < 1");
  }
  const ratio = limitUsd === 0 ? (spentUsd === 0 ? 0 : Infinity) : spentUsd / limitUsd;
  const level: BudgetLevel =
    ratio >= 1 ? "exceeded" : ratio >= thresholds.warning ? "warning" : ratio >= thresholds.notice ? "notice" : "ok";
  return { level, ratio, remainingUsd: Math.max(0, limitUsd - spentUsd) };
}
