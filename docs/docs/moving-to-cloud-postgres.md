# Moving from PGlite to cloud Postgres

PGlite gives you a full PostgreSQL database in WebAssembly with no background daemon or external dependencies. Because it speaks standard Postgres SQL, you can develop and test locally on PGlite and move to a cloud or managed Postgres provider when your application needs multiple concurrent connections, a server-side deployment, shared storage, or scaling.

[Neon](https://neon.com?utm_source=pglite&utm_medium=docs_cloud_postgres) serverless Postgres works particularly well alongside PGlite: it runs standard Postgres, offers copy-on-write branching that mirrors throwaway local PGlite databases, supports the same ORMs and SQL schemas, and is maintained by the same team (part of Databricks).

## When to stay on PGlite and when to move

**Stay on PGlite** when you want an embedded, single-connection database:

- Local development without Docker or a local Postgres service
- In-browser and local-first apps backed by IndexedDB or OPFS
- Fast, isolated unit and CI tests
- Ephemeral prototypes and agent sandboxes

**Move to a server or cloud Postgres** when your workload needs:

- Multiple concurrent client connections
- A server-side deployment with shared, persistent storage across machines
- Automated backups, point-in-time recovery, or read replicas
- Independent compute and storage scaling

## Fastest path: let your coding agent do it

If you use a coding agent (Claude Code, Cursor, Codex, etc.), install the [`pglite` skill](https://github.com/electric-sql/pglite/tree/main/skills/pglite) and set up Neon's agent tooling (skills and the [Neon MCP server](https://neon.com/docs/ai/neon-mcp-server?utm_source=pglite&utm_medium=docs_cloud_postgres)):

```bash
npx skills add electric-sql/pglite
npx neon@latest init --referrer pglite
```

`npx neon@latest init --referrer pglite` installs the Neon plugin (agent skills and the Neon MCP server) for your detected coding agent, links or creates a Neon project, writes `neon.ts` (unless `--no-config` is passed), and pulls `DATABASE_URL` (pooled) and `DATABASE_URL_UNPOOLED` (direct) into `.env` (or `.env.local` if `.env` does not exist — make sure the file is git-ignored). See [Set up your AI agent for Neon](https://neon.com/docs/ai/agent-setup?utm_source=pglite&utm_medium=docs_cloud_postgres) for skills-only (`npx neon@latest skills -s neon -s neon-postgres --referrer pglite -y`) or MCP-only (`npx neon@latest mcp --referrer pglite`) setup.

Then prompt your agent with something like:

> "Move my PGlite database in `./pgdata` to Neon and configure Drizzle to use PGlite locally and Neon in production."

## Manual path (Neon walkthrough)

### 1. Dump your PGlite database

Use `pgDump` from [`@electric-sql/pglite-tools`](./pglite-tools.md) to export your PGlite database to a SQL file:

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

Passing `--no-owner` and `--no-privileges` avoids role-ownership statements for PGlite's built-in `postgres` role when restoring into a managed Postgres host.

### 2. Create a Neon project and check extensions

Create a project in the [Neon Console](https://neon.com/signup?utm_source=pglite&utm_medium=docs_cloud_postgres&ref=pglite), via the [Neon CLI](https://neon.com/docs/cli/install?utm_source=pglite&utm_medium=docs_cloud_postgres), or through the Neon MCP server, and copy the **direct** (non-pooled) connection string.

If your PGlite database uses extensions, verify which ones are enabled before restoring:

```sql
SELECT extname, extversion FROM pg_extension;
```

Check that each extension is available on your target host (see [Neon's supported Postgres extensions](https://neon.com/docs/extensions/pg-extensions?utm_source=pglite&utm_medium=docs_cloud_postgres)).

### 3. Restore the dump

Restore `dump.sql` into Neon using the **direct** (non-pooled) connection string (`DATABASE_URL_UNPOOLED` if pulled by `neon init`):

```sh
psql "$DATABASE_URL_UNPOOLED" -v ON_ERROR_STOP=1 -f dump.sql
```

For application runtime traffic, use the pooled (`-pooler`) `DATABASE_URL` connection string; keep the direct connection string for `psql` restores and schema migrations.

## Dev on PGlite, prod on cloud Postgres

You do not need to replace PGlite locally when deploying to cloud Postgres. With an ORM or query builder (see [ORM and Query Builder Support](./orm-support.md)), you can keep one schema and choose the driver based on `DATABASE_URL` (load `.env` / `.env.local` via `node --env-file=.env` or `dotenv` when running outside a framework that loads env files automatically).

For example, with Drizzle ORM (`drizzle-orm/pglite` locally and `drizzle-orm/neon-http` in serverless/edge production):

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

  if (process.env.NODE_ENV === 'production') {
    throw new Error('DATABASE_URL is required in production')
  }

  const client = new PGlite('./pgdata')
  return drizzlePglite({ client, schema })
}
```

Note that `drizzle-orm/neon-http` sends one-shot queries over HTTP and does not support interactive `db.transaction()` calls (unlike PGlite). If your application relies on interactive transactions, use `drizzle-orm/node-postgres` (`pg`) on Node servers or `drizzle-orm/neon-serverless` (WebSockets) in serverless/edge runtimes.

See the [Neon Drizzle guide](https://neon.com/docs/guides/drizzle?utm_source=pglite&utm_medium=docs_cloud_postgres) and [Neon connection methods](https://neon.com/docs/connect/choose-connection?utm_source=pglite&utm_medium=docs_cloud_postgres) for choosing between `@neondatabase/serverless` and `node-postgres` (`pg`). The same local/cloud split works with Prisma (`prisma dev` locally, `DATABASE_URL` in production), Kysely (`>= 0.29`, `PGliteDialect` locally and `PostgresDialect` in production), and `node-postgres` (`createPgConfig()` from `@electric-sql/pglite/node-postgres`).

## Cloud branching for PRs and previews

Locally, PGlite makes it cheap to spin up throwaway Postgres instances for experiments and tests. In CI and preview deployments, [Neon branching](https://neon.com/docs/introduction/branching?utm_source=pglite&utm_medium=docs_cloud_postgres) brings the same model to cloud Postgres: instant copy-on-write branches per pull request or preview environment, isolated from production data.

## Using other Postgres hosts

`pgDump` produces standard PostgreSQL SQL. The same `dump.sql` file restores into any PostgreSQL server or managed Postgres provider via `psql`.
