import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";

/**
 * Layer L2 of the authorization design (spec 7.2): a short-lived signed job capability.
 * The web app signs it at enqueue time. The worker verifies it before acting.
 * The token carries ids only, never credentials, code or paths (spec 7.3).
 */

export const JobCapabilitySchema = z.strictObject({
  v: z.literal(1),
  jobId: z.uuid(),
  projectId: z.uuid(),
  repoId: z.number().int().positive(),
  sha: z.string().regex(/^[0-9a-f]{40}$/),
  exp: z.number().int().positive(),
});
export type JobCapability = z.infer<typeof JobCapabilitySchema>;
export type JobCapabilityClaims = Omit<JobCapability, "v" | "exp">;

export class CapabilityError extends Error {
  constructor(
    public readonly code: "malformed" | "bad_signature" | "expired" | "mismatch",
    message: string,
  ) {
    super(message);
    this.name = "CapabilityError";
  }
}

const MIN_SECRET_BYTES = 32;

function b64url(buf: Buffer): string {
  return buf.toString("base64url");
}

function sign(secret: string, body: string): Buffer {
  return createHmac("sha256", secret).update(body).digest();
}

function assertSecret(secret: string): void {
  if (Buffer.byteLength(secret, "utf8") < MIN_SECRET_BYTES) {
    throw new Error(`Capability secret must be at least ${MIN_SECRET_BYTES} bytes`);
  }
}

export function signJobCapability(
  secret: string,
  claims: JobCapabilityClaims,
  ttlSeconds: number,
  nowMs: number = Date.now(),
): string {
  assertSecret(secret);
  const payload: JobCapability = {
    v: 1,
    ...claims,
    exp: Math.floor(nowMs / 1000) + ttlSeconds,
  };
  JobCapabilitySchema.parse(payload);
  const body = b64url(Buffer.from(JSON.stringify(payload), "utf8"));
  return `${body}.${b64url(sign(secret, body))}`;
}

export function verifyJobCapability(
  secret: string,
  token: string,
  expected: Partial<JobCapabilityClaims> = {},
  nowMs: number = Date.now(),
): JobCapability {
  assertSecret(secret);
  const parts = token.split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    throw new CapabilityError("malformed", "Token must have two parts");
  }
  const [body, sig] = parts as [string, string];

  const given = Buffer.from(sig, "base64url");
  const wanted = sign(secret, body);
  if (given.length !== wanted.length || !timingSafeEqual(given, wanted)) {
    throw new CapabilityError("bad_signature", "Signature does not match");
  }

  let parsed: JobCapability;
  try {
    parsed = JobCapabilitySchema.parse(JSON.parse(Buffer.from(body, "base64url").toString("utf8")));
  } catch {
    throw new CapabilityError("malformed", "Payload failed validation");
  }

  if (Math.floor(nowMs / 1000) >= parsed.exp) {
    throw new CapabilityError("expired", "Capability has expired");
  }

  for (const [key, value] of Object.entries(expected)) {
    if (value !== undefined && parsed[key as keyof JobCapabilityClaims] !== value) {
      throw new CapabilityError("mismatch", `Claim ${key} does not match the job row`);
    }
  }
  return parsed;
}
