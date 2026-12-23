# pglite.dev

The website and docs for [PGlite](https://github.com/electric-sql/pglite), a Neon OSS project, in `docs/` of the pglite repo. It's the `pglite.dev` package in the repo's pnpm workspace.

## Stack

The same as Copybook (`neon-solutions/copybook`): Next.js 16 (App Router), Tailwind CSS 4, shadcn with the `base-sera` style on Base UI, Fumadocs (`fumadocs-ui` is aliased to `@fumadocs/base-ui`), and Phosphor icons. Linting and formatting are Ultracite (oxlint and oxfmt).

- From `docs/`: `pnpm dev` runs the site, `pnpm build` builds it. From the repo root: `pnpm --filter pglite.dev dev`.
- Both need the PGlite packages built, because the site uses them from the workspace. Either run `pnpm build:all` at the root, or download CI's build from a recent `main` run into the same paths the `publish-website-with-demos` job uses (`gh run download <run> -R electric-sql/pglite -n pglite-dist-node-v22.x -D packages/pglite/dist`, and the same for the pglite-tools, extensions and release artifacts), then `pnpm --filter @electric-sql/pglite-react --filter @electric-sql/pglite-repl build`.
- `pnpm check` lints and checks formatting, `pnpm fix` fixes what it can. `pnpm stylecheck` is the same check under the name the workspace's `pnpm -r stylecheck` and pre-commit hook use. The rest of the repo uses ESLint and Prettier; this folder doesn't.
- `pnpm typecheck` generates route types and runs `tsc`.

## Design

- PGlite yellow (`#f6f95c`) on `#131517` is the brand. Dark is the default theme.
- Neon green appears only where Neon does: the Neon OSS lockup in the header, the Neon mark, and the "Local to Neon" section. Don't put it next to the yellow in the same component.
- In light mode, yellow is a fill, never text. Use `text-brand-ink` for yellow-ish text and lines.
- Corners are square (`--radius: 0`), like the other Neon OSS sites. The elephant tile keeps its rounded square.
- Links to neon.com carry `utm_source=pglite`, a `utm_medium` for the surface they're on, and `utm_campaign=pglite`. Code builds them with `neonUtm` in `lib/neon-utm.ts`. Markdown and MDX files write the tags out. Leave `console.neon.tech` links and the metadata publisher URL bare. Neon CLI commands get `--referrer pglite`.
- The header (`components/neon-labs/*`) is shared with Copybook (`neon-solutions/copybook`). Keep the two copies in step, including the project list in `projects.tsx`.

## Docs

- Pages are MDX in `content/docs`. Fumadocs builds the sidebar from `meta.json` files.
- Only `app/layout.tsx`, `app/docs/**`, `lib/layout.shared.tsx`, `components/mdx.tsx`, and `components/landing/search-button.tsx` import from `fumadocs-ui`, so the docs UI can be swapped later.
- The content came from the VitePress docs this site replaced. Old VitePress paths such as `docs/docs/api.md` now live at `content/docs/api.mdx`.
- Keep every old pglite.dev URL working. When a page moves, add it to `lib/moved-pages.ts`. `next.config.ts` redirects it, and `proxy.ts` leaves it to that redirect.

## Hosting

- The repo's CI deploys the site to Netlify, in the `publish-website-with-demos` job of `.github/workflows/build_and_test.yml`. It runs `netlify build --filter pglite.dev` and `netlify deploy --no-build --filter pglite.dev --dir docs/.netlify/static` from the repo root. Keep the `--dir`: the static files are only in the publish directory while `netlify build` runs, so without it every static file 404s. CI then runs `check:links`, `check:agents` and the Playwright suite against the deploy. Pull requests get a preview at `https://pr-<number>--pglite.netlify.app`. Pushes to `main` deploy a draft, check it, then publish pglite.dev (unless publishing is locked in Netlify).
- `netlify.toml`'s paths are relative to the repo root, the base directory in that monorepo setup. Netlify's Next.js adapter installs itself, so don't add `@netlify/plugin-nextjs` unless you need to pin it.
- Netlify runs `proxy.ts` before the `next.config.ts` redirects. A path that redirects must not be rewritten in the proxy.
- The build command must stay `pnpm --filter pglite.dev build`, which runs the copy and facts scripts before `next build`. See "Examples and benchmark".
- Only production loads Plausible. `next.config.ts` turns Netlify's `CONTEXT` or Vercel's `VERCEL_ENV` into `DEPLOY_CONTEXT` at build time.

## Examples and benchmark

- `/examples/*.html` and `/benchmark/` are PGlite's own HTML examples and benchmark runners, listed on `/docs/examples`. Their sources are `packages/pglite/examples` and `packages/benchmark/src`. Edit them there.
- `scripts/copy-pglite-build.mjs` runs before `dev` and `build`. It copies them into `public/examples` and `public/benchmark`, applies a few rewrites so they load from this site, and copies the PGlite build they load from the workspace packages: `/dist/`, `/dist/vector/`, `/examples/pglite-tools/`, `/examples/pglite-repl/`, `/benchmark/{pglite,wa-sqlite}/`, and the old root `pglite.*`, `initdb.*` and contrib `*.tar.gz` files. All of it is gitignored. Never commit it.
- A rewrite that no longer matches fails the build, so a change to an example can't silently break it here.
- `tests/examples.spec.ts` runs every example and both benchmarks in Chromium.

## Generated files

- The extension catalog is `lib/extensions-data.ts`. `/extensions`, its Markdown copy, the MCP server and the REPL playground render it. After editing it, run `pnpm extension-loaders` to regenerate `lib/extension-loaders.ts`. CI runs it with `--check`.
- `lib/pglite-facts.json` (the PGlite version, its Postgres major version and its gzipped size, which the site states) is measured from the workspace's PGlite before `dev`, `build` and `typecheck`. It's gitignored.

## Packages

- There's one lockfile, `pnpm-lock.yaml` at the repo root, and the root's pnpm version. Lockfiles must only resolve from public hosts. `pnpm check:lockfile` checks the root lockfile, and CI runs it before installing.
- Keep `typescript`, `@types/node`, `@types/react` and `@types/react-dom` on the versions the rest of the workspace uses. pnpm hoists them, and a newer copy here changes what other packages resolve: a newer `@types/react` broke `pglite-repl`'s build.
- The site is private and versionless, and changesets ignores it. It needs no changeset.

## For agents reading the site

The site is meant to be read by coding agents as well as people. `/docs/agents` explains it to users.

- **Every URL lives in `lib/agent.ts`.** That covers Markdown copies, llms.txt, the MCP server, and the skill indexes. `lib/agent-discovery.ts` builds the server card and AI catalog from it, and `lib/discovery-links.ts` holds the `Link` header. Change URLs there, not in routes.
- **Markdown.** `/index.md` and `/extensions.md` come from `lib/markdown.ts`. The landing copy is in `lib/home.ts`, shared with the page. The docs' `.md` copies come from `lib/source.ts`. A new MDX component needs a text form in `toAgentMarkdown` there. `proxy.ts` serves the Markdown for `Accept: text/markdown`.
- **The skill** is the repo's `skills/pglite/` (at the repo root, not in `docs/`), so `npx skills add electric-sql/pglite` and the site serve the same files. The site serves it under `/.well-known/agent-skills/` and `/.well-known/skills/`, as a zip, so `npx skills add https://pglite.dev` installs the references too. Check any change against real PGlite before committing it.
- **Prompts and commands that users copy** are Copybook definitions in `lib/prompts.ts`. The hosted prompts are Copybook Markdown sources in `public/prompts/`. After changing a definition, run `pnpm exec copybook snapshot` and commit the snapshots. `pnpm check:copy` fails on a stale one.
- **The docs MCP server** is `app/mcp/route.ts`.
- **Checks.** `pnpm check:agents <url>` checks all of the above on a running site.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
