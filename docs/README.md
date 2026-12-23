# pglite.dev

The website and documentation for [PGlite](https://github.com/electric-sql/pglite), embeddable Postgres in WASM. A [Neon OSS](https://neon.com/?utm_source=pglite&utm_medium=readme&utm_campaign=pglite) project.

It's the `pglite.dev` package in this repo's workspace, and uses the PGlite packages from it, so build those first (`pnpm build:all` at the repo root, or see `AGENTS.md` for using CI's build). Then:

```bash
pnpm install
pnpm --filter pglite.dev dev
```

Open http://localhost:3000. Docs pages are MDX in `content/docs`. See `AGENTS.md` for the stack, the design rules, and how the site is deployed.

Until December 2026 the site lived in neon-solutions/pglite.dev. It moved here at commit `94965cd` of that repo.
