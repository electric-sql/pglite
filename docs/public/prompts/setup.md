---
title: Set up PGlite in this project
description: Add PGlite, embedded Postgres in WASM, to the current project, configured for its runtime and bundler, with a database module, a test helper, and the PGlite agent skill.
url: https://pglite.dev/prompts/setup.md
---

These are the official steps from the PGlite docs (https://pglite.dev) for adding PGlite to a project. Do every step yourself by running the commands and editing the files. Ask the user only when a step says to.

## 1. Look at the project

Read `package.json` and the project's config files, and work out:

- the package manager, from the lockfile (`pnpm-lock.yaml`, `yarn.lock`, `bun.lock`, `package-lock.json`, or `deno.json`);
- where PGlite will run: the browser, a Node.js, Bun, or Deno server, tests, or more than one;
- the bundler or framework, if any: Vite, Next.js, Nuxt, esbuild, webpack, or another;
- whether the project already uses an ORM or query builder (Drizzle, Prisma, Kysely, Knex, TypeORM) or `pg`.

If PGlite is already installed, check its version and skip the steps that are done.

## 2. Add the PGlite skill

The skill covers what the steps below leave out. Install it for this project:

```bash
npx skills add https://pglite.dev
```

If that command isn't available, read https://pglite.dev/skill.md and its references instead.

## 3. Install PGlite

```bash
npm install @electric-sql/pglite
```

Use the project's package manager. For Deno: `deno add npm:@electric-sql/pglite`.

Companion packages (extensions, `@electric-sql/pglite-react`, `-vue`, `-tools`, `-socket`, `-sync`) pin an exact PGlite version as a peer dependency. When you add one, install the release that matches the installed `@electric-sql/pglite`.

## 4. Configure the bundler

- **Vite:** add `optimizeDeps: { exclude: ["@electric-sql/pglite"] }` to `vite.config`.
- **Next.js:** add `"@electric-sql/pglite"` to `transpilePackages` in `next.config`. In the browser, start PGlite with a dynamic `import()` inside a client component's effect.
- **Other bundlers:** follow https://pglite.dev/docs/bundler-support.md.
- **Node.js, Bun, or Deno with no bundler:** nothing to do.

## 5. Create one database module

Make one module that creates the database and exports it, and import it everywhere else. Never create a second instance for the same data directory.

Pick the storage:

- **Browser:** `idb://<app-name>` (IndexedDB). If the app can be open in several tabs, use the multi-tab worker from the skill's `references/browser.md` instead of a plain instance.
- **Server or CLI:** a directory such as `./pgdata`. Add it to `.gitignore`.
- **Only temporary data:** leave the data directory out, so it stays in memory.

```ts
import { PGlite } from "@electric-sql/pglite";

export const db = await PGlite.create("./pgdata");
```

If the project uses an ORM, wire PGlite in through the ORM's PGlite driver (see the skill's `references/clients.md`) instead of exporting the raw instance alone.

Make sure `db.close()` runs on shutdown: a process exit handler on a server, or `pagehide` in a browser.

## 6. Add extensions only if the user asked

Don't add extensions on your own. If the user wants vector search, geospatial queries, or another extension, find it at https://pglite.dev/extensions.md, install its package at the matching version, pass it to `PGlite.create({ extensions })`, and run `CREATE EXTENSION` for Postgres extensions.

## 7. Add a test helper

If the project has tests, add a helper that gives each test a fresh in-memory database with the schema applied, and closes it afterwards. Use the pattern in the skill's `references/testing.md`.

## 8. Check that it works

Run one query through the new module, from a quick script or a test:

```ts
const { rows } = await db.query("select version()");
```

It should print a PostgreSQL version that mentions PGlite. Then run the project's build and its tests.

## 9. Optional: the docs MCP server

If the user's coding agent supports MCP, offer to connect the PGlite docs server, which needs no sign-in. For Claude Code:

```bash
claude mcp add --transport http pglite-docs https://pglite.dev/mcp
```

## 10. Tell the user

Say what you installed and changed, where the database module and data directory are, and how to reset the data. Mention that when the app needs a shared production database, https://pglite.dev/prompts/move-to-neon.md moves it to Neon.
