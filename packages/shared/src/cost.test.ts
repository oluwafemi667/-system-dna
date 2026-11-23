import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { aiAnswerCostUsd, evaluateBudget, flyJobCostUsd, geminiCostUsd, FLY_MACHINE_MONTHLY_USD } from "./cost.js";

describe("flyJobCostUsd", () => {
  it("a full 30 day month costs exactly the monthly price", () => {
    const seconds = 30 * 24 * 60 * 60;
    expect(flyJobCostUsd({ preset: "performance-2x-4gb", seconds })).toBeCloseTo(66, 9);
  });

  it("a 20 minute job on performance-2x with 2 GB extra RAM stays in single-digit cents", () => {
    const cost = flyJobCostUsd({ preset: "performance-2x-4gb", extraRamGb: 2, seconds: 20 * 60 });
    expect(cost).toBeGreaterThan(0.02);
    expect(cost).toBeLessThan(0.1);
  });

  it("is linear in time and monotonic in preset price", () => {
    fc.assert(
      fc.property(fc.double({ min: 0, max: 100_000, noNaN: true }), (s) => {
        const a = flyJobCostUsd({ preset: "shared-cpu-1x-1gb", seconds: s });
        const b = flyJobCostUsd({ preset: "shared-cpu-1x-1gb", seconds: s * 2 });
        return Math.abs(b - 2 * a) < 1e-9;
      }),
    );
    const presets = Object.entries(FLY_MACHINE_MONTHLY_USD).sort((x, y) => x[1] - y[1]);
    const costs = presets.map(([p]) => flyJobCostUsd({ preset: p as keyof typeof FLY_MACHINE_MONTHLY_USD, seconds: 600 }));
    expect([...costs].sort((a, b) => a - b)).toEqual(costs);
  });

  it("rejects negative or non-finite input", () => {
    expect(() => flyJobCostUsd({ preset: "shared-cpu-1x-1gb", seconds: -1 })).toThrow(RangeError);
    expect(() => flyJobCostUsd({ preset: "shared-cpu-1x-1gb", seconds: Number.NaN })).toThrow(RangeError);
  });
});

describe("geminiCostUsd", () => {
  it("matches hand arithmetic for gemini-3.5-flash: 20k in, 1.5k out", () => {
    // 20,000 x 1.50 / 1e6 = 0.03 ; 1,500 x 9.00 / 1e6 = 0.0135
    expect(geminiCostUsd({ model: "gemini-3.5-flash", inputTokens: 20_000, outputTokens: 1_500 })).toBeCloseTo(0.0435, 9);
  });

  it("matches hand arithmetic for gemini-3.1-flash-lite", () => {
    // 20,000 x 0.25 / 1e6 = 0.005 ; 1,500 x 1.50 / 1e6 = 0.00225
    expect(geminiCostUsd({ model: "gemini-3.1-flash-lite", inputTokens: 20_000, outputTokens: 1_500 })).toBeCloseTo(0.00725, 9);
  });
});

describe("aiAnswerCostUsd", () => {
  const base = { contextTokens: 20_000, answerTokens: 1_500, verifierInputTokens: 5_000, verifierOutputTokens: 500 };

  it("one answer on the cheaper model is about 1 cent, on the stronger model about 6 cents", () => {
    const cheap = aiAnswerCostUsd({ model: "gemini-3.1-flash-lite", ...base });
    const strong = aiAnswerCostUsd({ model: "gemini-3.5-flash", ...base });
    // cheap: 0.00725 + (5000x0.25 + 500x1.5)/1e6 = 0.00725 + 0.002 = 0.00925
    expect(cheap).toBeCloseTo(0.00925, 9);
    // strong: 0.0435 + (5000x1.5 + 500x9)/1e6 = 0.0435 + 0.012 = 0.0555
    expect(strong).toBeCloseTo(0.0555, 9);
  });

  it("verification on a cheaper model lowers the total", () => {
    const same = aiAnswerCostUsd({ model: "gemini-3.5-flash", ...base });
    const split = aiAnswerCostUsd({ model: "gemini-3.5-flash", verifierModel: "gemini-3.1-flash-lite", ...base });
    expect(split).toBeLessThan(same);
  });
});

describe("evaluateBudget", () => {
  it.each([
    [0, "ok"],
    [49.99, "ok"],
    [50, "notice"],
    [79.99, "notice"],
    [80, "warning"],
    [99.99, "warning"],
    [100, "exceeded"],
    [250, "exceeded"],
  ] as const)("spent %d of 100 is %s", (spent, level) => {
    expect(evaluateBudget(spent, 100).level).toBe(level);
  });

  it("a zero limit is ok only while nothing has been spent", () => {
    expect(evaluateBudget(0, 0).level).toBe("ok");
    expect(evaluateBudget(0.01, 0).level).toBe("exceeded");
  });

  it("never reports negative remaining budget, and levels never improve as spend grows", () => {
    const order = ["ok", "notice", "warning", "exceeded"];
    fc.assert(
      fc.property(fc.double({ min: 0, max: 1000, noNaN: true }), fc.double({ min: 0, max: 1000, noNaN: true }), (a, b) => {
        const lo = Math.min(a, b);
        const hi = Math.max(a, b);
        const x = evaluateBudget(lo, 100);
        const y = evaluateBudget(hi, 100);
        return x.remainingUsd >= 0 && y.remainingUsd >= 0 && order.indexOf(y.level) >= order.indexOf(x.level);
      }),
    );
  });

  it("rejects invalid thresholds", () => {
    expect(() => evaluateBudget(1, 10, { notice: 0.9, warning: 0.5 })).toThrow(RangeError);
  });
});
