# ORM and Query Builder Support

The following ORMs, Query Builders and Clients are known to work properly with
PGlite:

## Prisma

[Prisma](https://www.prisma.io/orm) is a type-safe ORM for TypeScript and Node.js with a declarative schema, a generated client and migrations.

The steps below were tested with Prisma ORM 7.

### Local development with `prisma dev`

The Prisma CLI includes a local Postgres server built on PGlite, so you need no extra package to develop against PGlite:

```bash
npm i @prisma/client@7 @prisma/adapter-pg
npm i -D prisma@7 dotenv
npx prisma init
npx prisma dev
```

`prisma dev` prints a `postgres://` connection string. Set it as `DATABASE_URL` in `.env` and add your models to `prisma/schema.prisma`:

```prisma
model User {
  id    Int     @id @default(autoincrement())
  email String  @unique
  name  String?
}
```

Then, in a second terminal, apply the schema and generate Prisma Client:

```bash
npx prisma migrate dev --name init
npx prisma generate
```

Prisma Client connects to the server through the `@prisma/adapter-pg` driver adapter:

```ts
import 'dotenv/config'
import { PrismaPg } from '@prisma/adapter-pg'
import { PrismaClient } from './generated/prisma/client'

const adapter = new PrismaPg({ connectionString: process.env.DATABASE_URL })
const prisma = new PrismaClient({ adapter })

await prisma.user.create({
  data: { email: 'alice@example.com' },
})

const users = await prisma.user.findMany()
console.log(users)
```

See the [Prisma local development docs](https://www.prisma.io/docs/local-development/postgres) for more details.

## Drizzle

[Drizzle](https://orm.drizzle.team) is a TypeScript ORM with support for many
databases, including PGlite. Features include:

- A declarative relational query API
- An SQL-like query builder API
- Migrations

To use PGlite with Drizzle, wrap you PGlite instance with a `drizzle()` call:

```sh
npm i drizzle-orm @electric-sql/pglite
npm i -D drizzle-kit
```

```ts
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';

const client = new PGlite();
const db = drizzle(client);

await db.select().from(...);
```

See the [Drizzle documentation](https://orm.drizzle.team/docs/connect-pglite)
for more details.

## Kysely

[Kysely](https://kysely.dev) is a **type-safe** TypeScript SQL query builder
with support for many databases, including PGlite. Features include:

- End-to-end type-safety and autocompletion
- Composable, predictable, escape-rich, fluent API.
- Cancellable, pluggable, hookable.
- Migrations and DDL builders too.
- Built-in PGlite dialect (since Kysely `0.29.0`)

To use Kysely with PGlite, install `kysely` (>= 0.29) alongside `@electric-sql/pglite`:

```bash
npm i @electric-sql/pglite kysely
```

Then create a Kysely instance using the built-in `PGliteDialect`:

```ts
import { PGlite } from '@electric-sql/pglite'
import { Kysely, PGliteDialect } from 'kysely'

// See https://kysely.dev/docs/generating-types
interface Database {
  person: {
    id: string
  }
}

const db = new Kysely<Database>({
  dialect: new PGliteDialect({
    pglite: new PGlite(),
  }),
})

const people = await db.selectFrom('person').selectAll().execute()
```

`pglite` can also be a function (sync or async), in which case the PGlite
instance is created lazily the first time a query runs:

```ts
new PGliteDialect({
  pglite: () => new PGlite('./path/to/pgdata'),
})
```

See the [Kysely documentation](https://kysely.dev/docs/getting-started?dialect=pglite)
for more details.

## Reylo

[Reylo](https://reylo.dev/docs/typescript) lets you import `.sql` files in TypeScript with inferred parameter and result types. In a Node 24+ project, install the runtime and dev dependencies:

```bash
npm i @electric-sql/pglite reylo
npm i -D typescript@7.1 @types/node @types/emscripten @electric-sql/pglite-socket
```

Enable the Reylo content mapper in `tsconfig.json`:

```json
{
  "compilerOptions": { "types": ["node", "emscripten"] },
  "contentMappers": [{ "package": "reylo" }]
}
```

Write a query in `double.sql`:

```sql
SELECT :n::int * 2 AS doubled;
```

Import the file and run it against a `PGlite` instance in `main.mts`:

```ts
import { PGlite } from '@electric-sql/pglite'
import double from './double.sql'

const db = new PGlite()
const row = await double.run(db, { n: 21 })
console.log(row.doubled) // 42
await db.close()
```

Calling `.run()` uses `PGlite` or the transaction passed to its `.transaction()` callback, with no socket or `pg`.

SQL analysis runs in a separate native process over a Postgres URL, not a JS client. For uncached SQL, [PGlite Socket](/docs/pglite-socket#one-off-commands) provides a temporary analysis database with `DATABASE_URL` for `tsc` and the Node loader:

```bash
npx pglite-server --port=0 --include-database-url --exit-after-run \
  --run "tsc --noEmit --runExternalCode && node --import reylo/register main.mts"
```

This example needs no tables, so an empty database works. For application queries, load the matching schema into that analysis database.

See the [Reylo PGlite docs](https://reylo.dev/docs/postgres#pglite) for more details.

## Knex.js

[Knex](https://knexjs.org/) is a stable, reliable Query Builder for various
database engines. Key features include:

- Query builder
- Schema builder
- Raw queries
- Database migration tool

To use Knex.js with PGlite, add knex and the third party [knex-pglite](https://github.com/czeidler/knex-pglite)
library to your project:

```bash
npm i @electric-sql/pglite knex knex-pglite
```

Then you can setup a regular Knex instance:

```javascript
import { knex } from 'knex'
import ClientPgLite from 'knex-pglite'

export const db = knex({
  client: ClientPgLite,
  dialect: 'postgres',
  connection: { connectionString: 'idb://my-database' },
})
```

Now you can check [Knex documentation](https://knexjs.org/guide/query-builder.html)
and [knex-pglite](https://github.com/czeidler/knex-pglite) documentation for
more details.

## Orange ORM

[Orange ORM](https://orange-orm.io) is a modern, TypeScript-first ORM that runs in Node.js, Bun, Deno and the browser. It follows the Active-Record pattern and ships with an expressive, LINQ-style query API. Key features include:

- Rich querying and deep filtering
- Active-Record-style change tracking
- Fully-typed models with **zero code-generation**
- Seamless integration with **PGlite** across runtimes

To use Orange ORM with PGlite, add [orange-orm](https://github.com/alfateam/orange-orm)
library to your project:

```bash
npm i @electric-sql/pglite orange-orm
```

```javascript
import orange from 'orange-orm'
const db = map.pglite('idb://my-db')

await db.query(`
  create table if not exists task (
    id uuid primary key default gen_random_uuid(),
    title text,
    done boolean
  )
`)

const map = orange.map((x) => ({
  task: x.table('task').map(({ column }) => ({
    id: column('id').uuid().primary(),
    title: column('title').string(),
    done: column('done').boolean(),
  })),
}))

await db.task.insert({ title: 'Write docs', done: false })

const tasks = await db.task.getAll({
  where: (x) => x.done.eq(false),
})
console.log(JSON.stringify(tasks))
```

## TypeORM

[TypeORM](https://typeorm.io/) is an ORM that can run in NodeJS, the Browser, and many other platforms. Key features include:

- Clean object-relational model
- Eager and lazy associations (relations)
- Automatic migration generation
- Elegant-syntax, flexible and powerful QueryBuilder.

To use TypeORM with PGlite, add the third party [typeorm-pglite](https://www.npmjs.com/package/typeorm-pglite)
library to your project:

```bash
npm i @electric-sql/pglite typeorm-pglite
```

typeorm-pglite works with TypeORM's existing postgres dialect. Just provide the PGliteDriver to the driver data source option:

```javascript
import { PGliteDriver, getPGliteInstance } from 'typeorm-pglite'
import { DataSource } from 'typeorm'

const PGliteDataSource = new DataSource({
  type: 'postgres',
  driver: new PGliteDriver().driver,
})

// You can access the internal PGlite instance using getPGliteInstance function
const pgliteDb = await getPGliteInstance()
```

Check [TypeORM documentation](https://typeorm.io/data-source)
and [typeorm-pglite](https://github.com/muraliprajapati/typeorm-pglite) documentation for
more details.

## node-postgres 'pg'

[node-postgres] node-postgres is a collection of node.js modules for interfacing with your PostgreSQL database. It has support for callbacks, promises, async/await, connection pooling, prepared statements, cursors, streaming results, C/C++ bindings, rich type parsing, and more!

You can use node-postgres with PGlite in Node.js by creating a `PGlitePgConfig` object with `createPgConfig()` from `@electric-sql/pglite/node-postgres` and passing it to the node-postgres interfaces such as `Client`, `Pool`, `pg-cursor` etc.:

```javascript
import { Client } from 'pg'
import { createPgConfig } from '@electric-sql/pglite/node-postgres'

const pgliteConfig = createPgConfig()
const client = new Client(pgliteConfig)
await client.connect()

await client.query(`
    CREATE TABLE IF NOT EXISTS test (
      id SERIAL PRIMARY KEY,
      name TEXT
    );
  `)
```

Or use it with Pool

```javascript
import { Pool } from 'pg'
import { createPgConfig } from '@electric-sql/pglite/node-postgres'

const pgliteConfig = createPgConfig()
const pool = new Pool(pgliteConfig)
const poolConn = await pool.connect()

await poolConn.query(`
    CREATE TABLE IF NOT EXISTS test (
      id SERIAL PRIMARY KEY,
      name TEXT
    );
  `)
```

Or with `pg-cursor`

```javascript
import { Pool } from 'pg'
import Cursor from 'pg-cursor'
import { createPgConfig } from '@electric-sql/pglite/node-postgres'

const pgliteConfig = createPgConfig()
const pool = new Pool(pgliteConfig)
const poolConn = await pool.connect()

const cursor = poolConn.query(new Cursor('SELECT * FROM items;'))
```

To use an existing PGlite instance, for example to share it with other code, pass it to `createPgConfig()`. node-postgres doesn't close it; you do that yourself when you're done:

```javascript
import { Client } from 'pg'
import { PGlite } from '@electric-sql/pglite'
import { createPgConfig } from '@electric-sql/pglite/node-postgres'

const pglite = new PGlite()
const client = new Client(createPgConfig(pglite))
await client.connect()
```
