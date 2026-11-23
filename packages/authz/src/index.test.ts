import { describe, expect, it } from "vitest";
import {
  CapabilityError,
  signJobCapability,
  verifyJobCapability,
  type JobCapabilityClaims,
} from "./index.js";

const SECRET = "0123456789abcdef0123456789abcdef-test-only";
const claims: JobCapabilityClaims = {
  jobId: "11111111-1111-4111-8111-111111111111",
  projectId: "22222222-2222-4222-8222-222222222222",
  repoId: 42,
  sha: "a".repeat(40),
};
const T0 = 1_800_000_000_000;

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (e) {
    return e instanceof CapabilityError ? e.code : `other:${String(e)}`;
  }
  return undefined;
}

describe("job capability (L2)", () => {
  it("round-trips valid claims", () => {
    const token = signJobCapability(SECRET, claims, 60, T0);
    const out = verifyJobCapability(SECRET, token, claims, T0 + 1000);
    expect(out.jobId).toBe(claims.jobId);
    expect(out.projectId).toBe(claims.projectId);
  });

  it("rejects an expired token", () => {
    const token = signJobCapability(SECRET, claims, 60, T0);
    expect(codeOf(() => verifyJobCapability(SECRET, token, claims, T0 + 61_000))).toBe("expired");
  });

  it("rejects a token signed with another secret", () => {
    const token = signJobCapability(SECRET, claims, 60, T0);
    const other = "another-secret-another-secret-another-secret";
    expect(codeOf(() => verifyJobCapability(other, token, claims, T0))).toBe("bad_signature");
  });

  it("rejects a tampered payload (project swapped)", () => {
    const token = signJobCapability(SECRET, claims, 60, T0);
    const [body, sig] = token.split(".") as [string, string];
    const payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    payload.projectId = "33333333-3333-4333-8333-333333333333";
    const forged = `${Buffer.from(JSON.stringify(payload)).toString("base64url")}.${sig}`;
    expect(codeOf(() => verifyJobCapability(SECRET, forged, claims, T0))).toBe("bad_signature");
  });

  it("rejects a valid token whose claims differ from the job row", () => {
    const token = signJobCapability(SECRET, claims, 60, T0);
    const row = { ...claims, projectId: "33333333-3333-4333-8333-333333333333" };
    expect(codeOf(() => verifyJobCapability(SECRET, token, row, T0))).toBe("mismatch");
  });

  it.each(["", "abc", "a.b.c", ".", "a."])("rejects malformed token %j", (t) => {
    expect(codeOf(() => verifyJobCapability(SECRET, t, claims, T0))).toMatch(/malformed|bad_signature/);
  });

  it("refuses to sign or verify with a short secret", () => {
    expect(() => signJobCapability("short", claims, 60, T0)).toThrow(/at least 32 bytes/);
  });

  it("refuses to sign claims that are not ids (no code, paths or credentials in the token)", () => {
    const bad = { ...claims, sha: "../../etc/passwd" };
    expect(() => signJobCapability(SECRET, bad, 60, T0)).toThrow();
  });
});
