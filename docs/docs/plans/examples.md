# Plan: serve the PGlite examples and benchmark from this site

Today the pglite repo's CI (`build_and_test.yml`, job `publish-website-with-demos`, step "Build demo site") copies `packages/pglite/dist`, `packages/pglite/examples`, `packages/benchmark/dist` and the pglite-tools dist into one directory next to the VitePress docs and deploys it to pglite.dev. This site replaces all of that.

## 1. Inventory (pglite @ d20cb1b7, the "Version Packages" commit that set 0.6.3)

There is no `@electric-sql/pglite@0.6.3` git tag (tags stop at 0.6.0), so the sync pins the commit that set the version instead.

| File | Loads |
| --- | --- |
| basic, copy, fts, notify, plpgsql `.html` | import map `@electric-sql/pglite` → `../dist/index.js` |
| query-params `.html` + `.js`, dump-data-dir `.html` + `.js` | `../dist/index.js` (the `.js` holds the code) |
| live, live-changes, live-incremental `.html` | `../dist/index.js`, `../dist/live/index.js` |
| vector `.html` | `../dist/index.js`, `../dist/vector/index.js` (pgvector) |
| worker `.html` + worker-process `.js` | `../dist/worker/index.js`, `../dist/live/index.js`, `../dist/vector/index.js`, module worker |
| opfs `.html` + opfs-worker `.js` | `../dist/worker/index.js`, module worker, `opfs-ahp://` |
| memfs2opfs `.html` + memfs2opfs-worker `.js` | `../dist/worker/index.js`, `../dist/fs/memfs2opfs.js`, optional worker (`?worker`) |
| pg_dump `.html` | `../dist/index.js`, `./pglite-tools/pg_dump.js` (symlink to pglite-tools dist in the repo) |
| repl `.html`, repl-idb `.html` | `../../pglite-repl/dist-webcomponent/Repl.js`, `../dist/vector/index.js` (broken on the old site: neither path was deployed) |
| basic.js, pg_dump.js | Node versions of the examples, served as source only |
| utils.js, styles.css | shared: utils.js fetches each script's source to show it on the page |
| benchmark `src/*` (index.html, rtt.html, benchmarks.js, rtt.js, both workers, 18 `.sql`, styles.css) | `./pglite/index.js`, `./wa-sqlite/{src,dist}/…`, comlink from unpkg.com |

## 2. Source of truth

- `scripts/sync-examples.mjs` fetches the files above from GitHub at the pinned commit, applies the rewrites below, and writes `public/examples/` and `public/benchmark/`. These are committed (about 100 KB of HTML/JS/SQL). `--check` fails if the committed copy is stale. It refuses to run if the installed `@electric-sql/pglite` isn't the pinned version.
- `scripts/copy-pglite-build.mjs` runs before `dev` and `build` and copies the build files from `node_modules` into `public/` (gitignored):
  - `@electric-sql/pglite/dist` → `/dist/` (ESM, wasm, data, extension tarballs; no CJS or types)
  - `@electric-sql/pglite-pgvector/dist` → `/dist/vector/` (the path the examples already use)
  - `@electric-sql/pglite-tools/dist` → `/examples/pglite-tools/`
  - `@electric-sql/pglite-repl/dist-webcomponent` → `/examples/pglite-repl/`
  - `pglite.{wasm,data,js}`, `initdb.{wasm,js}` → `/` (old root URLs)
  - for the benchmark: pglite dist (no tarballs) → `/benchmark/pglite/`, wa-sqlite `src` + `dist` → `/benchmark/wa-sqlite/`, comlink → `/benchmark/comlink.mjs`

## 3. Imports and rewrites (in the sync script)

- pgvector: no rewrite; `/dist/vector/` is a copy of `@electric-sql/pglite-pgvector`.
- pg_dump: no rewrite; `./pglite-tools/` is a copy of `@electric-sql/pglite-tools@0.5.3` (new dependency, peer `@electric-sql/pglite@0.6.3`).
- REPL: `../../pglite-repl/dist-webcomponent/Repl.js` → `./pglite-repl/Repl.js`.
- Benchmark: unpkg comlink → `./comlink.mjs` (new dependency `comlink`), and a `<base href="/benchmark/">` so `/benchmark` without a slash still resolves its scripts. wa-sqlite is a new dependency from GitHub at v0.9.14, as in the benchmark package.

## 4. Routing

- Drop the `PGLITE_DEMOS_ORIGIN` fallback rewrites and the conditional `/benchmark` redirect. `/benchmark` (and `/benchmark/`, which Next.js strips to `/benchmark`) redirect to `/benchmark/index.html`, always.
- `proxy.ts` only matches `/`, `/extensions` and `/docs/*`, so it never sees these files. The `.html` redirects already exclude `examples/`, `benchmark/`, `dist/`.
- Headers: `application/wasm` for `.wasm`, verified at runtime. No example needs cross-origin isolation (no SharedArrayBuffer); verify in the browser.

## 5. Links

- `content/docs/examples.mdx` already lists most examples by relative URL. Add the missing ones (memfs2opfs, REPL, REPL with IndexedDB) and the benchmark.
- `content/docs/filesystems.mdx` names `memfs2opfs.html` as a repo path: link it.
- `content/docs/benchmarks.mdx` links `/benchmark/` and `/benchmark/rtt.html`: keep.
- `scripts/check-links.mjs` stops skipping `/examples/`, `/benchmark/`, `/dist/`.
- `scripts/old-urls.txt` gets every example, both benchmark pages, `/benchmark`, `/dist/index.js` and the root build files.

## 6. Agents

- `lib/agent.ts` and llms.txt don't list example URLs; the examples page's Markdown copy carries the links. Check that it does.
- AGENTS.md: a note on how the examples are synced and copied.

## 7. pglite repo

Draft (not a PR) in `docs/plans/pglite-ci.md`: remove the docs build and the Netlify deploy from `publish-website-with-demos`, keep the demos artifact for PRs.

## Proof

`pnpm check`, `typecheck`, `build`, `check:links`, `check:lockfile`, `test:e2e`, plus `tests/examples.spec.ts`, which opens every example and both benchmark pages and waits for each one's success output with no console errors.
