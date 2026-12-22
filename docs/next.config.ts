import path from "node:path";

import { createMDX } from "fumadocs-mdx/next";
import type { NextConfig } from "next";

import { DISCOVERY_LINK, DISCOVERY_LINK_SOURCES } from "./lib/discovery-links";
import { MOVED_PAGES } from "./lib/moved-pages";

const withMDX = createMDX();

/** This site lives in `docs/` of the pglite repo. */
const workspaceRoot = path.resolve(process.cwd(), "..");

/**
 * Images the VitePress site served from `docs/public/img`. Other sites and
 * old READMEs embed them, so each one points at the same image here.
 * `/img/postgres-new.png` has no equivalent and is served from `public/`.
 */
const OLD_IMAGES = [
  { destination: "/benchmarks/:file", source: "/img/benchmark/:file" },
  {
    destination: "/brand/:file.svg",
    source: "/img/brand/:file(icon|icon-light|logo|logo-light)\\.svg",
  },
  { destination: "/brand/icon-light.svg", source: "/img/brand/icon-light.png" },
  { destination: "/opengraph-image", source: "/img/brand/og-image.png" },
  {
    destination: "/apple-icon.png",
    source: "/img/favicons/apple-touch-icon.png",
  },
  {
    destination: "/icon.svg",
    source: "/img/favicons/:file(favicon-16x16|favicon-32x32)\\.png",
  },
] as const;

/**
 * The HTML examples and benchmark runners are synced from the pglite repo
 * into `public/` by `pnpm sync:examples`. The PGlite build they load is
 * copied there from node_modules before every build.
 */
const DEMO_HEADERS = [
  {
    headers: [{ key: "Content-Type", value: "application/wasm" }],
    source: "/:path*.wasm",
  },
];

/**
 * Where this build is deployed: Netlify's CONTEXT (`production`,
 * `deploy-preview`, `branch-deploy`) or Vercel's VERCEL_ENV (`production`,
 * `preview`). Netlify only sets CONTEXT during the build, so it's inlined
 * here for pages rendered later too. A build elsewhere counts as production.
 */
const deployContext =
  process.env.CONTEXT ?? process.env.VERCEL_ENV ?? "production";

/**
 * Netlify previews and branch deploys give their own URL for canonical
 * links, llms.txt and the MCP server card, so checks against a preview stay
 * on it. Production, and builds elsewhere, keep lib/shared.ts's default.
 */
const previewUrl =
  deployContext === "deploy-preview" || deployContext === "branch-deploy"
    ? process.env.DEPLOY_PRIME_URL
    : undefined;
const siteUrl = process.env.NEXT_PUBLIC_SITE_URL ?? previewUrl;

const nextConfig: NextConfig = {
  env: {
    DEPLOY_CONTEXT: deployContext,
    ...(siteUrl ? { NEXT_PUBLIC_SITE_URL: siteUrl } : {}),
  },
  headers: () =>
    Promise.resolve([
      ...DISCOVERY_LINK_SOURCES.map((source) => ({
        headers: [{ key: "Link", value: DISCOVERY_LINK }],
        source,
      })),
      ...DEMO_HEADERS,
    ]),
  // The pglite repo's workspace root, so builds and the Netlify function
  // trace the workspace packages the site links to.
  outputFileTracingRoot: workspaceRoot,
  reactStrictMode: true,
  redirects: () =>
    Promise.resolve([
      ...MOVED_PAGES.map((page) => ({ ...page, permanent: true })),
      ...OLD_IMAGES.map((image) => ({ ...image, permanent: true })),
      // VitePress also answered on `.html` paths, except for the demos.
      { destination: "/", permanent: true, source: "/index.html" },
      {
        destination: "/:path*",
        permanent: true,
        source: "/:path((?!examples/|benchmark/|dist/).*)/index.html",
      },
      {
        destination: "/:path",
        permanent: true,
        source: "/:path((?!examples/|benchmark/|dist/).*)\\.html",
      },
      // Next.js strips the slash from `/benchmark/`, and the runner loads
      // its scripts by relative URL, so it needs a URL inside `/benchmark/`.
      {
        destination: "/benchmark/index.html",
        permanent: false,
        source: "/benchmark",
      },
    ]),
  rewrites: () =>
    Promise.resolve({
      afterFiles: [
        // A short URL for the PGlite agent skill.
        {
          destination: "/.well-known/agent-skills/pglite/SKILL.md",
          source: "/skill.md",
        },
        // Serve each docs page as Markdown at `/docs/<page>.md`.
        { destination: "/llms.mdx/docs/content.md", source: "/docs.md" },
        {
          destination: "/llms.mdx/docs/:path*/content.md",
          source: "/docs/:path*.md",
        },
      ],
      beforeFiles: [],
    }),
  // PGlite loads its WASM and data with `new URL(..., import.meta.url)`.
  transpilePackages: [
    "@electric-sql/pglite",
    "@electric-sql/pglite-repl",
    "@electric-sql/pglite-postgis",
  ],
  turbopack: {
    resolveAlias: {
      // Extension packages import these behind a Node check; the browser never runs that code.
      "fs/promises": { browser: "./lib/shims/empty.js" },
    },
    root: workspaceRoot,
  },
};

export default withMDX(nextConfig);
