# Moving from PGlite to Cloud Postgres (Neon)

PGlite is built for local development, in-browser apps, tests, and sandboxes. When an application needs multiple concurrent connections, a server-side deployment, shared persistent storage across machines, automated backups, or scaling, move the server-side database to a hosted Postgres instance.

[Neon](https://neon.com?utm_source=pglite&utm_medium=skill) serverless Postgres (Lakebase Postgres) pairs well with PGlite: it runs standard Postgres, supports copy-on-write branching for preview and CI environments, and works behind the same ORMs and SQL schemas.

## 1. Export the PGlite Database with `pgDump`

Install `@electric-sql/pglite-tools` and dump the local PGlite data directory to a plain SQL file:

```bash
npm install @electric-sql/pglite-tools
```

```ts
import { PGlite } from '@electric-sql/pglite'
import { pgDump } from '@electric-sql/pglite-tools/pg_dump'
import { writeFile } from 'node:fs/promises'

const pg = await PGlite.create('./pgdata')
const dump = await pgDump({
  pg,
  args: ['--no-owner', '--no-privileges'],
})
await writeFile('dump.sql', await dump.text())
await pg.close()
```

Passing `--no-owner` and `--no-privileges` omits `ALTER ... OWNER TO postgres` statements. PGlite runs as the `postgres` role internally, whereas managed Postgres hosts like Neon assign a project role (such as `neondb_owner`).

## 2. Provision a Neon Project and Get a Direct Connection String

Choose whichever option matches the current environment (check with the user before running interactive setup commands):

1. **Neon MCP Server / `neon-postgres` skill (if already available):** Use the Neon MCP tools or `neon` / `neon-postgres` skills to create or link a project and retrieve the direct connection string.
2. **All-in-one agent setup (`neon init`, recommended when not yet set up):** Run `npx neon@latest init` ([`neon init` reference](https://neon.com/docs/cli/init.md)). It installs the Neon plugin (which bundles the `neon` and `neon-postgres` skills plus the [Neon MCP Server](https://neon.com/docs/ai/neon-mcp-server.md)), links or creates a project, and writes `DATABASE_URL` into `.env`. Pass `--claimable` if the user wants a [Claimable Neon](https://neon.com/docs/reference/claimable-neon.md) database without signing up first.
   - To install **only the skills** (`neon` + `neon-postgres`, since `neon-postgres` builds on `neon`):
     ```bash
     npx neon@latest skills -s neon -s neon-postgres -y
     # or without the Neon CLI:
     npx skills add neondatabase/agent-skills -s neon -s neon-postgres -y
     ```
   - To install **only the Neon MCP Server** (`https://mcp.neon.tech/mcp`):
     ```bash
     npx neon@latest mcp
     ```
3. **Neon CLI only:** Install the [Neon CLI](https://neon.com/docs/cli/install.md) (`npm i -g neon@latest`), authenticate with `neon login`, create a project with `neon projects create`, and fetch the direct connection string with [`neon connection-string`](https://neon.com/docs/cli/connection-string.md) (use `neon connection-string --pooled` for application runtime traffic).
4. **Neon Console:** Create a project in the [Neon Console](https://neon.com/signup?utm_source=pglite&utm_medium=skill&ref=pglite) and copy the connection string from the project dashboard.

Use a **direct** (non-pooled) connection string for `psql` restores and schema migrations. Use the **pooled** (`-pooler`) connection string for application runtime traffic. See [Connection pooling](https://neon.com/docs/connect/connection-pooling.md).

## 3. Verify Extensions Before Restoring

Check which extensions are installed in the PGlite database:

```sql
SELECT extname, extversion FROM pg_extension;
```

Confirm each non-default extension in `dump.sql` is supported on Neon before restoring. See the [Neon PostgreSQL extensions list](https://neon.com/docs/extensions/pg-extensions).

## 4. Restore into Neon

Restore the SQL dump into the target database using `psql`:

```bash
psql "$DIRECT_DATABASE_URL" -v ON_ERROR_STOP=1 -f dump.sql
```

After restoring, spot-check tables and row counts (and confirm `search_path` if your schema uses non-`public` schemas).

## 5. Dev on PGlite, Prod on Neon

You do not have to give up PGlite locally after deploying to Neon. Keep a single schema and switch the driver by environment.

### Drizzle Example

Install `drizzle-orm` plus `@neondatabase/serverless` (for serverless/edge runtimes) or `pg` (for long-running Node servers; see [Choose a connection method](https://neon.com/docs/connect/choose-connection.md)):

```ts
import { PGlite } from '@electric-sql/pglite'
import { drizzle as drizzlePglite } from 'drizzle-orm/pglite'
import { neon } from '@neondatabase/serverless'
import { drizzle as drizzleNeon } from 'drizzle-orm/neon-http'
import * as schema from './schema'

export function createDb() {
  if (process.env.DATABASE_URL) {
    const sql = neon(process.env.DATABASE_URL)
    return drizzleNeon({ client: sql, schema })
  }
  const client = new PGlite('./pgdata')
  return drizzlePglite({ client, schema })
}
```

For Drizzle configuration and migrations with Neon, see the [Neon Drizzle guide](https://neon.com/docs/guides/drizzle.md) and [Neon Serverless driver docs](https://neon.com/docs/serverless/serverless-driver.md).

### Other ORMs and Clients

- **Prisma / Kysely:** Use PGlite locally (`prisma dev` or Kysely's `PGliteDialect`) and switch `DATABASE_URL` / dialect to Neon in production.
- **node-postgres (`pg`):** PGlite exposes `createPgConfig()` from `@electric-sql/pglite/node-postgres` for local `pg` clients, while production points `pg.Pool` at Neon's `DATABASE_URL`.

## 6. Cloud Branching for PRs and Previews

In local dev and unit tests, PGlite gives each run a clean, disposable database. In CI and preview deployments, [Neon branching](https://neon.com/docs/introduction/branching.md) provides the cloud equivalent: instant copy-on-write database branches per pull request or preview environment, with schema and data isolated from production.

## Other Postgres Hosts

`pgDump` produces standard PostgreSQL SQL. The same `dump.sql` file restores into any PostgreSQL server via `psql` if the user is targeting a different host or self-managed Postgres.

## Further Resources

- [Neon docs index for agents (`llms.txt`)](https://neon.com/docs/llms.txt)
- [Set up your AI agent for Neon](https://neon.com/docs/ai/agent-setup.md)
- [Neon Agent Skills](https://neon.com/docs/ai/agent-skills?utm_source=pglite&utm_medium=skill)
- [Neon MCP Server](https://neon.com/docs/ai/neon-mcp-server.md)
- [PGlite `pgDump` docs](https://pglite.dev/docs/pglite-tools)
