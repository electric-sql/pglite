# pglite.dev

The website and docs for [PGlite](https://github.com/electric-sql/pglite), a Neon OSS project. PGlite's code lives in `electric-sql/pglite`; this repo is only the site.

## Stack

The same as Copybook (`neon-solutions/copybook`): Next.js 16 (App Router), Tailwind CSS 4, shadcn with the `base-sera` style on Base UI, Fumadocs (`fumadocs-ui` is aliased to `@fumadocs/base-ui`), and Phosphor icons. Linting and formatting are Ultracite (oxlint and oxfmt).

- `pnpm dev` runs the site, `pnpm build` builds it.
- `pnpm check` lints and checks formatting, `pnpm fix` fixes what it can.
- `pnpm typecheck` generates route types and runs `tsc`.

## Design

- PGlite yellow (`#f6f95c`) on `#131517` is the brand. Dark is the default theme.
- Neon green appears only where Neon does: the Neon OSS lockup in the header, the Neon mark, and the "Local to Neon" section. Don't put it next to the yellow in the same component.
- In light mode, yellow is a fill, never text. Use `text-brand-ink` for yellow-ish text and lines.
- Corners are square (`--radius: 0`), like the other Neon OSS sites. The elephant tile keeps its rounded square.
- Links to neon.com carry `utm_source=pglite`, a `utm_medium` for the surface they're on, and `utm_campaign=pglite`. Code builds them with `neonUtm` in `lib/neon-utm.ts`. Markdown and MDX files write the tags out. Leave `console.neon.tech` links and the metadata publisher URL bare. Neon CLI commands get `--referrer pglite`.
- The header (`components/neon-labs/*`) is shared with Copybook. Keep the two copies in step, including the project list in `projects.tsx`.

## Docs

- Pages are MDX in `content/docs`. Fumadocs builds the sidebar from `meta.json` files.
- Only `app/layout.tsx`, `app/docs/**`, `lib/layout.shared.tsx`, `components/mdx.tsx`, and `components/landing/search-button.tsx` import from `fumadocs-ui`, so the docs UI can be swapped later.
- The content came from the pglite repo's VitePress docs. Until pglite.dev points here, changes to `docs/` in the pglite repo need porting by hand.
- Keep every old pglite.dev URL working. When a page moves, add it to `lib/moved-pages.ts`. `next.config.ts` redirects it, and `proxy.ts` leaves it to that redirect.

## Hosting

- The site deploys on Netlify, configured in `netlify.toml`. Netlify's Next.js adapter installs itself, so don't add `@netlify/plugin-nextjs` unless you need to pin it.
- Netlify runs `proxy.ts` before the `next.config.ts` redirects. A path that redirects must not be rewritten in the proxy.
- The build command must stay `pnpm build`, which copies the PGlite build into `public/` before `next build`. See "Examples and benchmark".
- Only production loads Plausible. `next.config.ts` turns Netlify's `CONTEXT` or Vercel's `VERCEL_ENV` into `DEPLOY_CONTEXT` at build time.

## Examples and benchmark

- `/examples/*.html` and `/benchmark/` are PGlite's own HTML examples and benchmark runners, listed on `/docs/examples`. `pnpm sync:examples` copies them from the pglite repo into `public/examples` and `public/benchmark`, pinned to the commit that released the installed `@electric-sql/pglite`. Don't edit them here: fix them upstream, or add a rewrite to the sync script. `pnpm sync:examples --check` fails on a stale copy.
- When upgrading `@electric-sql/pglite`, set `PGLITE_COMMIT` in `scripts/sync-examples.mjs` to the pglite commit that released it (the "Version Packages" commit), then sync.
- The PGlite build they load (`/dist/`, `/dist/vector/`, `/examples/pglite-tools/`, `/examples/pglite-repl/`, `/benchmark/{pglite,wa-sqlite}/`, and the old root `pglite.*` and `initdb.*` files) is copied from node_modules by `scripts/copy-pglite-build.mjs` before `dev` and `build`, and is gitignored. Never commit it.
- `tests/examples.spec.ts` runs every example and both benchmarks in Chromium.

## Packages

- Lockfiles must only resolve from public hosts. `pnpm check:lockfile` checks it, and CI runs it before installing.

## For agents reading the site

The site is meant to be read by coding agents as well as people. `/docs/agents` explains it to users.

- **Every URL lives in `lib/agent.ts`.** That covers Markdown copies, llms.txt, the MCP server, and the skill indexes. `lib/agent-discovery.ts` builds the server card and AI catalog from it, and `lib/discovery-links.ts` holds the `Link` header. Change URLs there, not in routes.
- **Markdown.** `/index.md` and `/extensions.md` come from `lib/markdown.ts`. The landing copy is in `lib/home.ts`, shared with the page. The docs' `.md` copies come from `lib/source.ts`. A new MDX component needs a text form in `toAgentMarkdown` there. `proxy.ts` serves the Markdown for `Accept: text/markdown`.
- **The skill** is in `skills/pglite/`. The site serves it under `/.well-known/agent-skills/` and `/.well-known/skills/`, as a zip, so `npx skills add https://pglite.dev` installs the references too. Check any change against real PGlite before committing it.
- **Prompts and commands that users copy** are Copybook definitions in `lib/prompts.ts`. The hosted prompts are Copybook Markdown sources in `public/prompts/`. After changing a definition, run `pnpm exec copybook snapshot` and commit the snapshots. `pnpm check:copy` fails on a stale one.
- **The docs MCP server** is `app/mcp/route.ts`.
- **Checks.** `pnpm check:agents <url>` checks all of the above on a running site.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
