import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { excludedByName, scanText, shannonEntropy, PLACEHOLDER, type SecretType } from "./index.js";
import { fake, privateKeyBodyLines, secretLines, secretValues } from "./fixtures.js";

const types = (text: string, path = "a.ts"): SecretType[] => scanText(text, path).findings.map((f) => f.type);

describe("excludedByName", () => {
  it.each([".env", ".env.local", ".env.production", "apps/web/.env.example", "prod.env", "keys/server.pem", "tls.key", "store.p12", "release.keystore", "x.jks", "deploy/id_rsa", "terraform.tfstate", "prod.tfvars", "service-account.json", "serviceAccount-prod.json", ".aws/credentials", "credentials.json", "secrets.yaml", ".netrc", ".pgpass"])("excludes %s", (p) => {
    expect(excludedByName(p)).toBe(true);
  });
  it.each(["src/env.ts", "environment.ts", ".envrc.md".replace(".md", ".md"), "src/keys.ts", "README.md", "id_rsa.pub", "package.json", ".npmrc", "src/key.tsx", "monkey.ts", "envelope.ts"])("keeps %s", (p) => {
    expect(excludedByName(p)).toBe(false);
  });
});

describe("provider patterns", () => {
  const cases: Array<[string, () => string, SecretType]> = [
    ["AWS access key", () => `const k = "${fake.awsAccessKey()}";`, "aws_access_key"],
    ["AWS secret assignment", fake.awsSecretAssignment, "aws_secret_key"],
    ["GitHub token", () => `token: ${fake.githubToken()}`, "github_token"],
    ["GitHub fine-grained token", () => `x ${fake.githubFineGrained()} y`, "github_token"],
    ["Slack token", () => `SLACK=${fake.slackToken()}`, "slack_token"],
    ["Stripe key", () => `const s = '${fake.stripeKey()}'`, "stripe_key"],
    ["Google API key", () => `key=${fake.googleKey()}`, "google_api_key"],
    ["Anthropic key", () => `k=${fake.anthropicKey()}`, "anthropic_key"],
    ["OpenAI key", () => `k=${fake.openaiKey()}`, "openai_key"],
    ["SendGrid key", () => `k=${fake.sendgridKey()}`, "sendgrid_key"],
    ["npm token", () => `k=${fake.npmToken()}`, "npm_token"],
    ["Supabase service role JWT", () => `const k = "${fake.jwt("service_role")}"`, "supabase_service_role"],
    ["other JWT", () => `const k = "${fake.jwt("anon")}"`, "jwt"],
    ["password in URL", () => `DATABASE = "${fake.urlWithPassword()}"`, "url_credentials"],
    ["PEM private key", fake.privateKeyBlock, "private_key"],
    ["truncated PEM private key", fake.truncatedPrivateKey, "private_key"],
    ["named password literal", fake.namedPassword, "named_assignment"],
    ["high entropy literal", fake.highEntropy, "high_entropy_string"],
  ];
  it.each(cases)("detects %s", (_n, make, type) => {
    expect(types(make())).toContain(type);
  });
  it("labels JWTs by role, so a service key is called what it is", () => {
    expect(types(fake.jwt("service_role"))).toEqual(["supabase_service_role"]);
  });
});

describe("redaction", () => {
  it("removes every planted value, in every format, from the output", () => {
    const text = secretLines().join("\n");
    const { redacted } = scanText(text, "src/config.ts");
    for (const v of secretValues()) expect(redacted.includes(v), `leaked: ${v.slice(0, 6)}...`).toBe(false);
  });

  it("removes the whole body of a PEM block, not just its header", () => {
    const { redacted } = scanText(`before\n${fake.privateKeyBlock()}\nafter`);
    for (const line of privateKeyBodyLines()) expect(redacted.includes(line)).toBe(false);
    expect(redacted.startsWith("before\n")).toBe(true);
    expect(redacted.endsWith("\nafter")).toBe(true);
  });

  it("keeps the line count, so evidence line numbers stay valid", () => {
    const text = `a\n${fake.privateKeyBlock()}\nb\n${fake.namedPassword()}\nc\n`;
    const { redacted } = scanText(text);
    expect(redacted.split("\n").length).toBe(text.split("\n").length);
    expect(redacted.split("\n")[0]).toBe("a");
    expect(redacted.split("\n").at(-2)).toBe("c");
  });

  it("reports types and line ranges, and never the value", () => {
    const text = `x\ny\n${fake.privateKeyBlock()}\nz\n${fake.githubToken()}`;
    const { findings } = scanText(text);
    expect(findings).toEqual([
      { type: "private_key", startLine: 3, endLine: 7 },
      { type: "github_token", startLine: 9, endLine: 9 },
    ]);
    const serialized = JSON.stringify(findings);
    for (const v of secretValues()) expect(serialized.includes(v)).toBe(false);
  });

  it("leaves the surrounding code intact", () => {
    const { redacted } = scanText(`const t = "${fake.githubToken()}"; call(t);`);
    expect(redacted).toBe(`const t = "${PLACEHOLDER("github_token")}"; call(t);`);
  });

  it("is stable: scanning redacted output finds nothing new", () => {
    const text = secretLines().join("\n");
    const once = scanText(text, "a.ts").redacted;
    expect(scanText(once, "a.ts").findings).toEqual([]);
  });

  it("merges overlapping matches into one redaction", () => {
    const text = `const apiKey = "${fake.stripeKey()}";`;
    const { redacted, findings } = scanText(text);
    expect(redacted.match(/REDACTED/g)).toHaveLength(1);
    expect(findings).toHaveLength(1);
  });

  it("property: redaction never changes the number of lines and never throws", () => {
    fc.assert(
      fc.property(fc.array(fc.oneof(fc.string(), fc.constantFrom(...secretLines())), { maxLength: 12 }), (parts) => {
        const text = parts.join("\n");
        const { redacted } = scanText(text, "x.ts");
        return redacted.split("\n").length === text.split("\n").length;
      }),
      { numRuns: 200 },
    );
  });

  it("property: no planted value survives redaction wherever the line is placed", () => {
    const clean = (t: string): string => t.replace(/[\n"'`=:]/g, " ");
    fc.assert(
      fc.property(fc.integer({ min: 0, max: secretLines().length - 1 }), fc.string({ maxLength: 20 }), fc.string({ maxLength: 20 }), (i, pre, post) => {
        const { redacted } = scanText(`${clean(pre)}\n${secretLines()[i]}\n${clean(post)}`, "x.ts");
        return !redacted.includes(secretValues()[i] ?? "\u0000");
      }),
      { numRuns: 300 },
    );
  });
});

describe("things that are not secrets", () => {
  it.each([
    ["a placeholder", 'const password = "changeme";'],
    ["an env reference", 'const password = process.env.DB_PASSWORD;'],
    ["a type annotation", "password: string;"],
    ["UI label text", 'label: { password: "Enter your password" }'],
    ["a template", 'const token = "${TOKEN}";'],
    ["a git object id", `const sha = "${"a1b2c3d4e5".repeat(4)}";`],
    ["a short value", 'const token = "abc";'],
    ["a lockfile integrity hash", `integrity: "${["sha", "512-", "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789AbCdEfGhIjKlMnOpQr"].join("")}"`],
    ["ordinary code", "export function add(a: number, b: number) { return a + b; }"],
  ])("does not flag %s", (_n, text) => {
    expect(types(text)).toEqual([]);
  });

  it("does not scan lockfiles for entropy", () => {
    const line = `    resolution: {integrity: "${fake.highEntropy().match(/"([^"]+)"/)![1]}"}`;
    expect(types(line, "pnpm-lock.yaml")).toEqual([]);
  });

  it("measures entropy sensibly", () => {
    expect(shannonEntropy("aaaaaaaa")).toBe(0);
    expect(shannonEntropy("abcdefgh")).toBeCloseTo(3, 5);
  });
});

describe("JSON-escaped and backslash-quoted strings", () => {
  it("redacts values inside escaped quotes (code embedded in JSON, snapshots)", () => {
    const v = [fake.awsSecretAssignment(), fake.namedPassword(), fake.highEntropy()];
    const text = JSON.stringify({ k: v });
    expect(text).toContain('\\"');
    const { redacted, findings } = scanText(text, "config.json");
    for (const val of secretValues().filter((x) => [14, 40, 50].includes(x.length))) expect(redacted).not.toContain(val);
    expect(findings.length).toBeGreaterThanOrEqual(3);
    expect(JSON.parse(redacted)).toBeTruthy();
  });
  it("plain quotes still behave exactly as before", () => {
    const { redacted } = scanText(fake.namedPassword(), "a.ts");
    expect(redacted).not.toContain(secretValues()[13]!);
  });
});
