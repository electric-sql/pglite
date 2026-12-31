import { render, toText } from "@copybook/core";

import { pglite } from "./pglite";
import { installPglite } from "./prompts";

const defaultSiteUrl =
  process.env.NODE_ENV === "production"
    ? "https://pglite.dev"
    : "http://localhost:3000";

export const siteConfig = {
  description:
    "Run a full Postgres database locally in WASM, with reactivity and live sync.",
  locale: "en_US",
  /** For search results, which show about 150 characters. */
  metaDescription: `PGlite is Postgres ${pglite.postgresMajor} compiled to WASM: a full database in ${pglite.gzippedMb}MB gzipped for the browser, Node.js, Bun, and Deno, with extensions and live queries.`,
  name: "PGlite",
  publisher: { name: "Neon", url: "https://neon.com" },
  title: "PGlite: embeddable Postgres in WASM",
  url: process.env.NEXT_PUBLIC_SITE_URL ?? defaultSiteUrl,
} as const;

/** Where PGlite's code lives. The site itself is in a separate repo. */
export const pgliteRepo = {
  branch: "main",
  repo: "pglite",
  user: "electric-sql",
} as const;

export const githubUrl = `https://github.com/${pgliteRepo.user}/${pgliteRepo.repo}`;
export const npmUrl = "https://www.npmjs.com/package/@electric-sql/pglite";
export const discordUrl = "https://discord.electric-sql.com";
export const neonUrl = "https://neon.com";
export const electricUrl = "https://electric-sql.com";

export const installCommand = toText(render(installPglite));

export const docsRoute = "/docs";
export const docsContentRoute = "/llms.mdx/docs";

/** Each docs page as Markdown, for agents: `/docs/<page>.md`. */
export const getPageMarkdownUrl = (page: { slugs: string[] }) => {
  const segments = [...page.slugs, "content.md"];
  return { segments, url: `${docsContentRoute}/${segments.join("/")}` };
};

/** Open Graph images are 1.91:1, the size every platform crops from. */
export const ogImageSize = { height: 630, width: 1200 } as const;

/** Each docs page's Open Graph image, rendered at build time. */
export const docsImageRoute = "/og/docs";

export const getPageImage = (page: { slugs: string[] }) => {
  const segments = [...page.slugs, "image.png"];
  return { segments, url: `${docsImageRoute}/${segments.join("/")}` };
};

/**
 * Points search engines at the HTML page a Markdown copy comes from, so the
 * copy isn't indexed alongside it. Agents still read the Markdown.
 */
export const canonicalLink = (path: string) =>
  `<${siteConfig.url}${path}>; rel="canonical"`;
