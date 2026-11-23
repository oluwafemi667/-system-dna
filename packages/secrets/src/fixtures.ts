/**
 * Fake credentials for tests, assembled at run time from fragments so this repository never contains
 * a literal that a secret scanner (including GitHub push protection) would flag. None of these is real.
 */
const rep = (c: string, n: number): string => c.repeat(n);
const mixed = (n: number, seed = 0): string => {
  const alphabet = "aB3dE5gH7jK9mN1pQ2sT4vW6yZ8cF0hL";
  let out = "";
  for (let i = 0; i < n; i++) out += alphabet[(i * 7 + seed * 13 + (i >> 2)) % alphabet.length];
  return out;
};
const b64url = (o: unknown): string => Buffer.from(JSON.stringify(o)).toString("base64url");

export const fake = {
  awsAccessKey: () => ["AK", "IA", rep("Q", 4), "7XYZ", "2ABC", "3DEF"].join(""),
  awsSecretAssignment: () => `aws_secret_access_key = "${mixed(40, 1)}"`,
  githubToken: () => ["gh", "p_", mixed(36, 2)].join(""),
  githubFineGrained: () => ["github", "_pat_", mixed(30, 3)].join(""),
  slackToken: () => ["xo", "xb-", "1234567890-", mixed(24, 4)].join(""),
  stripeKey: () => ["sk", "_live_", mixed(24, 5)].join(""),
  googleKey: () => ["AI", "za", mixed(35, 6)].join(""),
  anthropicKey: () => ["sk", "-ant-", mixed(40, 7)].join(""),
  openaiKey: () => ["sk", "-proj-", mixed(48, 8)].join(""),
  sendgridKey: () => ["S", "G.", mixed(22, 9), ".", mixed(30, 10)].join(""),
  npmToken: () => ["npm", "_", mixed(36, 11)].join(""),
  jwt: (role: string) => [b64url({ alg: "HS256", typ: "JWT" }), b64url({ role, iss: "fake", pad: rep("x", 10) }), mixed(43, 12)].join("."),
  urlWithPassword: () => `postgres://app_user:${mixed(16, 13)}@db.internal:5432/app`,
  privateKeyBlock: () => ["-----BEGIN ", "RSA PRIVATE KEY-----\n", mixed(64, 14), "\n", mixed(64, 15), "\n", mixed(40, 16), "\n-----END ", "RSA PRIVATE KEY-----"].join(""),
  truncatedPrivateKey: () => ["-----BEGIN ", "OPENSSH PRIVATE KEY-----\n", mixed(64, 17), "\n", mixed(64, 18)].join(""),
  namedPassword: () => `const password = "${mixed(14, 19)}";`,
  highEntropy: () => `const blob = "${mixed(48, 20)}x9";`,
};

/** One source line per fake credential, each with the context a real occurrence would have. */
export function secretLines(): string[] {
  const f = fake;
  return [
    `const a = "${f.awsAccessKey()}";`,
    f.awsSecretAssignment(),
    `token: ${f.githubToken()}`,
    `x ${f.githubFineGrained()} y`,
    `SLACK=${f.slackToken()}`,
    `const s = '${f.stripeKey()}'`,
    `key=${f.googleKey()}`,
    `k=${f.anthropicKey()}`,
    `k=${f.openaiKey()}`,
    `k=${f.sendgridKey()}`,
    `k=${f.npmToken()}`,
    `const k = "${f.jwt("service_role")}"`,
    `DATABASE = "${f.urlWithPassword()}"`,
    f.namedPassword(),
    f.highEntropy(),
  ];
}

/** The secret values themselves. If any appears in an output, redaction failed. */
export function secretValues(): string[] {
  const f = fake;
  const quoted = (s: string): string => s.match(/"([^"]+)"/)?.[1] ?? "";
  return [
    f.awsAccessKey(),
    quoted(f.awsSecretAssignment()),
    f.githubToken(),
    f.githubFineGrained(),
    f.slackToken(),
    f.stripeKey(),
    f.googleKey(),
    f.anthropicKey(),
    f.openaiKey(),
    f.sendgridKey(),
    f.npmToken(),
    f.jwt("service_role"),
    f.urlWithPassword().match(/:\/\/[^:]+:([^@]+)@/)?.[1] ?? "",
    quoted(f.namedPassword()),
    quoted(f.highEntropy()),
  ];
}

/** The base64 body lines of the fake PEM block. They are only detectable inside the block, never on their own. */
export const privateKeyBodyLines = (): string[] => fake.privateKeyBlock().split("\n").slice(1, 4);
