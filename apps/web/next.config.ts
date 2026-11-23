import type { NextConfig } from "next";

const config: NextConfig = {
  // The UI package ships TypeScript source, so Next compiles it with the app.
  transpilePackages: ["@system-dna/ui"],
  poweredByHeader: false,
  reactStrictMode: true,
};

export default config;
