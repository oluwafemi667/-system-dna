/**
 * Secret detection and redaction (spec 6.3).
 *
 * Two jobs, both run inside the extractor before any other component sees repository bytes:
 *   1. `excludedByName`: files that are credentials by their name or extension are never read, stored or analyzed.
 *   2. `scanText`: matched values inside other files are replaced with a placeholder, and a finding is
 *      recorded with the type and location. THE VALUE IS NEVER PART OF A FINDING.
 *
 * Redaction preserves the number of lines, so line numbers in evidence stay valid. Columns on a redacted
 * line may shift, because a placeholder is not the same length as the value it replaced.
 *
 * Honest limits: this is pattern and entropy matching. It will miss secrets in formats it has no rule for
 * and will redact some harmless strings. A finding list is therefore a floor, not a proof of absence.
 */

export type SecretType =
  | "secret_file"
  | "private_key"
  | "aws_access_key"
  | "aws_secret_key"
  | "github_token"
  | "slack_token"
  | "stripe_key"
  | "google_api_key"
  | "openai_key"
  | "anthropic_key"
  | "sendgrid_key"
  | "npm_token"
  | "jwt"
  | "supabase_service_role"
  | "url_credentials"
  | "named_assignment"
  | "high_entropy_string";

export interface Finding {
  type: SecretType;
  /** Absent for whole-file findings such as an excluded `.env`. */
  startLine?: number;
  endLine?: number;
}

export const PLACEHOLDER = (t: SecretType): string => `[REDACTED:${t}]`;

// ---- Whole-file exclusion by name -------------------------------------------------------------

const EXCLUDED_BASENAMES = new Set([
  ".netrc",
  "_netrc",
  ".pgpass",
  ".htpasswd",
  ".git-credentials",
  ".dockercfg",
  ".s3cfg",
  "credentials",
  "credentials.json",
  "secrets.json",
  "secrets.yml",
  "secrets.yaml",
  "kubeconfig",
  "id_rsa",
  "id_dsa",
  "id_ecdsa",
  "id_ed25519",
  "terraform.tfstate",
  "terraform.tfstate.backup",
]);
const EXCLUDED_EXTENSIONS = [".pem", ".key", ".p12", ".pfx", ".jks", ".keystore", ".p8", ".ppk", ".kdbx", ".tfvars", ".tfstate"];

/** True when the file is a credential by name. The caller must then skip it without reading it. */
export function excludedByName(path: string): boolean {
  const base = (path.split("/").pop() ?? "").toLowerCase();
  if (base === ".env" || base.startsWith(".env.")) return true;
  if (EXCLUDED_BASENAMES.has(base)) return true;
  if (/^service[-_]?account.*\.json$/.test(base)) return true;
  if (base.endsWith(".env")) return true; // production.env, local.env
  const lower = path.toLowerCase();
  if (lower.includes("/.aws/credentials") || lower.endsWith(".docker/config.json")) return true;
  return EXCLUDED_EXTENSIONS.some((e) => base.endsWith(e));
}

// ---- Content rules -----------------------------------------------------------------------------

interface Rule {
  type: SecretType;
  re: RegExp;
  /** Which capture group is the secret value. 0 = the whole match. */
  group?: number;
}

const RULES: Rule[] = [
  { type: "private_key", re: /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END (?:[A-Z]+ )*PRIVATE KEY(?: BLOCK)?-----|$(?![\s\S]))/g },
  { type: "aws_access_key", re: /\b(?:AKIA|ASIA|AGPA|AIDA|AROA|ANPA|ANVA)[A-Z0-9]{16}\b/g },
  { type: "aws_secret_key", re: /aws[\w .-]{0,24}(?:secret|private)[\w .-]{0,16}(?:\\*["'])?\s*[:=]\s*\\*["']([A-Za-z0-9/+=]{40})\\*["']/gi, group: 1 },
  { type: "github_token", re: /\b(?:gh[pousr]_[A-Za-z0-9]{36,255}|github_pat_[A-Za-z0-9_]{22,255})\b/g },
  { type: "slack_token", re: /\bxox[abprs]-[A-Za-z0-9-]{10,}\b|https:\/\/hooks\.slack\.com\/services\/T[A-Z0-9]+\/B[A-Z0-9]+\/[A-Za-z0-9]+/g },
  { type: "stripe_key", re: /\b(?:[sr]k_(?:live|test)_|whsec_)[A-Za-z0-9]{16,}\b/g },
  { type: "google_api_key", re: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  { type: "anthropic_key", re: /\bsk-ant-[A-Za-z0-9_-]{20,}\b/g },
  { type: "openai_key", re: /\bsk-(?:proj-)?[A-Za-z0-9_-]{32,}\b/g },
  { type: "sendgrid_key", re: /\bSG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}\b/g },
  { type: "npm_token", re: /\bnpm_[A-Za-z0-9]{36}\b|_authToken\s*=\s*([^\s"']{8,})/g, group: 0 },
  { type: "jwt", re: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g },
  { type: "url_credentials", re: /\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@'"`<>]+:([^\s@'"`/<>]{3,})@/gi, group: 1 },
];

const NAME = String.raw`(?:pass(?:word|wd|phrase)?|pwd|secret|api[_-]?key|apikey|(?:auth|access|refresh|bearer|session)[_-]?token|token|access[_-]?key|private[_-]?key|client[_-]?secret|credential)s?`;
const NAMED = new RegExp(String.raw`(?<![A-Za-z0-9])(?:\\*["'])?[A-Za-z0-9_.-]*${NAME}[A-Za-z0-9_.-]*(?:\\*["'])?\s*[:=]\s*(\\*["'\x60])([^"'\x60\n]{6,200})\1`, "gi");
const PLACEHOLDER_VALUE = /^(?:\*+|x+|\.+|<.*>|\$\{.*\}|\{\{.*\}\}|%[A-Z_]+%|your[\w .-]*|example[\w .-]*|placeholder[\w .-]*|dummy[\w .-]*|changeme|change[-_ ]me|todo|none|null|undefined|true|false|string|required|\[redacted[^\]]*\])$/i;

const QUOTED_LONG = /(\\*["'\x60])([A-Za-z0-9+/=_-]{32,200})\1/g;

export function shannonEntropy(s: string): number {
  const freq = new Map<string, number>();
  for (const ch of s) freq.set(ch, (freq.get(ch) ?? 0) + 1);
  let h = 0;
  for (const n of freq.values()) {
    const p = n / s.length;
    h -= p * Math.log2(p);
  }
  return h;
}

const LOCKFILE = /(?:^|\/)(?:pnpm-lock\.yaml|package-lock\.json|yarn\.lock|bun\.lockb?|npm-shrinkwrap\.json)$/;

interface Span {
  start: number;
  end: number;
  type: SecretType;
}

function looksLikeLabel(v: string): boolean {
  // "Enter your password" style UI text, not a credential.
  return /^[A-Za-z][A-Za-z ,.'!?-]*$/.test(v) && v.includes(" ");
}

function jwtType(token: string): SecretType {
  try {
    const payload = JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8")) as { role?: unknown };
    return payload.role === "service_role" ? "supabase_service_role" : "jwt";
  } catch {
    return "jwt";
  }
}

function collect(text: string, path: string): Span[] {
  const spans: Span[] = [];
  for (const rule of RULES) {
    rule.re.lastIndex = 0;
    for (let m = rule.re.exec(text); m; m = rule.re.exec(text)) {
      if (m[0].length === 0) {
        rule.re.lastIndex++;
        continue;
      }
      const g = rule.group ?? 0;
      const value = m[g];
      if (value === undefined || value.startsWith("[REDACTED:")) continue;
      const start = g === 0 ? m.index : m.index + m[0].indexOf(value);
      spans.push({ start, end: start + value.length, type: rule.type === "jwt" ? jwtType(value) : rule.type });
    }
  }
  NAMED.lastIndex = 0;
  for (let m = NAMED.exec(text); m; m = NAMED.exec(text)) {
    const value = m[2] ?? "";
    if (PLACEHOLDER_VALUE.test(value) || looksLikeLabel(value) || /^(?:process|import)\.env\b/.test(value)) continue;
    const start = m.index + m[0].lastIndexOf(value);
    spans.push({ start, end: start + value.length, type: "named_assignment" });
  }
  if (!LOCKFILE.test(path)) {
    QUOTED_LONG.lastIndex = 0;
    for (let m = QUOTED_LONG.exec(text); m; m = QUOTED_LONG.exec(text)) {
      const v = m[2] ?? "";
      const before = text.slice(Math.max(0, m.index - 24), m.index);
      if (/(?:integrity|sha\d+-|sha\d+:|checksum|hash)\W*$/i.test(before)) continue;
      if (/^[0-9a-f]+$/i.test(v)) continue; // hex digests and git object ids
      const classes = [/[a-z]/, /[A-Z]/, /\d/].filter((r) => r.test(v)).length;
      if (classes >= 2 && shannonEntropy(v) >= 4.5) {
        const start = m.index + (m[1] ?? "").length;
        spans.push({ start, end: start + v.length, type: "high_entropy_string" });
      }
    }
  }
  return spans;
}

function mergeSpans(spans: Span[]): Span[] {
  const sorted = [...spans].sort((a, b) => a.start - b.start || b.end - a.end);
  const out: Span[] = [];
  for (const s of sorted) {
    const last = out[out.length - 1];
    if (last && s.start < last.end) {
      if (s.end > last.end) last.end = s.end;
    } else out.push({ ...s });
  }
  return out;
}

export interface ScanResult {
  /** The text with every finding replaced by a placeholder. Same number of lines as the input. */
  redacted: string;
  findings: Finding[];
}

export function scanText(text: string, path = ""): ScanResult {
  const spans = mergeSpans(collect(text, path));
  if (spans.length === 0) return { redacted: text, findings: [] };

  const lineStarts: number[] = [0];
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) lineStarts.push(i + 1);
  const lineOf = (offset: number): number => {
    let lo = 0;
    let hi = lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if ((lineStarts[mid] ?? 0) <= offset) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };

  let out = "";
  let cursor = 0;
  const findings: Finding[] = [];
  for (const s of spans) {
    const secret = text.slice(s.start, s.end);
    const newlines = (secret.match(/\n/g) ?? []).length;
    out += text.slice(cursor, s.start) + PLACEHOLDER(s.type) + "\n".repeat(newlines);
    cursor = s.end;
    findings.push({ type: s.type, startLine: lineOf(s.start), endLine: lineOf(s.end - 1) });
  }
  out += text.slice(cursor);
  return { redacted: out, findings };
}
