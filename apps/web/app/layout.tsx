import "@fontsource-variable/hanken-grotesk/index.css";
import "@fontsource-variable/jetbrains-mono/index.css";
import { color } from "@system-dna/design-tokens";
import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "SYSTEM DNA", template: "%s | SYSTEM DNA" },
  description: "Evidence-backed dependency and impact analysis for TypeScript repositories.",
};

export const viewport: Viewport = { colorScheme: "dark", themeColor: color.bg0 };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <a
          href="#main"
          className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-control focus:bg-bg-2 focus:px-3 focus:py-2 focus:text-ui"
        >
          Skip to content
        </a>
        {children}
      </body>
    </html>
  );
}
