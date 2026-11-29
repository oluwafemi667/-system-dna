import type { NextConfig } from "next";

const config: NextConfig = {
  // The UI package ships TypeScript source, so Next compiles it with the app.
  transpilePackages: ["@system-dna/ui"],
  poweredByHeader: false,
  // The static demo bundle is read at runtime by the API routes, so tracing must include it in a serverless build.
  outputFileTracingIncludes: { "/api/**": ["./demo-data/**/*"] },
  reactStrictMode: true,
  async headers() {
    // Content-Security-Policy without a per-request nonce: Next inlines small bootstrap scripts, so script-src needs
    // 'unsafe-inline'. Everything else is closed: same-origin only, no framing, no plugins, no base-tag or form hijack.
    // A nonce-based policy (dynamic rendering through the proxy) is the planned hardening, see docs/threat-model.md T15.
    const dev = process.env.NODE_ENV !== "production";
    const csp = [
      "default-src 'self'",
      `script-src 'self' 'unsafe-inline'${dev ? " 'unsafe-eval'" : ""}`,
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob:",
      "font-src 'self'",
      "connect-src 'self'",
      "object-src 'none'",
      "base-uri 'none'",
      "form-action 'self'",
      "frame-ancestors 'none'",
    ].join("; ");
    return [
      {
        source: "/:path*",
        headers: [
          { key: "Content-Security-Policy", value: csp },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=()" },
          { key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" },
        ],
      },
    ];
  },
};

export default config;
