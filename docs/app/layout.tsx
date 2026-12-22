import { RootProvider } from "fumadocs-ui/provider/next";
import type { Metadata, Viewport } from "next";
import { Geist_Mono, Inter } from "next/font/google";
import Script from "next/script";
import type { ReactNode } from "react";

import "./globals.css";
import { ThemeHotkey } from "@/components/theme-hotkey";
import { siteConfig } from "@/lib/shared";
import { cn } from "@/lib/utils";

const inter = Inter({ subsets: ["latin"], variable: "--font-inter" });

const geistMono = Geist_Mono({
  subsets: ["latin"],
  variable: "--font-geist-mono",
});

export const metadata: Metadata = {
  applicationName: siteConfig.name,
  authors: [siteConfig.publisher],
  creator: siteConfig.publisher.name,
  description: siteConfig.metaDescription,
  metadataBase: new URL(siteConfig.url),
  openGraph: {
    description: siteConfig.metaDescription,
    locale: siteConfig.locale,
    siteName: siteConfig.name,
    title: siteConfig.title,
    type: "website",
    url: "/",
  },
  publisher: siteConfig.publisher.name,
  title: {
    default: siteConfig.title,
    template: `%s | ${siteConfig.name}`,
  },
  // X falls back to og:image, so the OG images serve it too.
  twitter: { card: "summary_large_image" },
};

/**
 * Plausible, loaded the way the old VitePress site loaded it, so the existing
 * pglite.dev dashboard keeps its data. Production builds only, and not on
 * Netlify or Vercel previews. `next.config.ts` sets DEPLOY_CONTEXT.
 */
const loadAnalytics =
  process.env.NODE_ENV === "production" &&
  process.env.DEPLOY_CONTEXT === "production";

/** The site's backgrounds, for the browser's toolbar. */
export const viewport: Viewport = {
  themeColor: [
    { color: "#fbfbf8", media: "(prefers-color-scheme: light)" },
    { color: "#131517", media: "(prefers-color-scheme: dark)" },
  ],
};

const RootLayout = ({ children }: Readonly<{ children: ReactNode }>) => (
  <html
    className={cn("font-sans antialiased", inter.variable, geistMono.variable)}
    lang="en"
    suppressHydrationWarning
  >
    <body className="flex min-h-screen flex-col">
      <RootProvider
        theme={{
          attribute: "class",
          // PGlite has always been dark; light is there for those who pick it.
          defaultTheme: "dark",
          disableTransitionOnChange: true,
          enableSystem: false,
        }}
      >
        <ThemeHotkey />
        {children}
      </RootProvider>
      {loadAnalytics ? (
        <Script
          data-domain="pglite.dev"
          defer
          src="https://plausible.io/js/script.js"
          strategy="afterInteractive"
        />
      ) : null}
    </body>
  </html>
);

export default RootLayout;
