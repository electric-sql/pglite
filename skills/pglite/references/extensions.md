# Extensions

Official docs: [Extensions Catalog](https://pglite.dev/extensions/) · [Extension Development](https://pglite.dev/extensions/development) · [Locale Support](https://pglite.dev/docs/localesupport)

## Bundled `contrib/*` Extensions

- Import contrib extensions from `@electric-sql/pglite/contrib/<name>` (for example, `citext`, `pg_trgm`, `uuid_ossp`, `hstore`, `ltree`) and pass them to `extensions` in `PGlite.create(...)`.
- Run `CREATE EXTENSION IF NOT EXISTS ...;` after initializing the instance.

```ts
import { PGlite } from '@electric-sql/pglite'
import { citext } from '@electric-sql/pglite/contrib/citext'
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm'
import { uuid_ossp } from '@electric-sql/pglite/contrib/uuid_ossp'

const db = await PGlite.create({
  extensions: { citext, pg_trgm, uuid_ossp },
})

await db.exec(`
  CREATE EXTENSION IF NOT EXISTS citext;
  CREATE EXTENSION IF NOT EXISTS pg_trgm;
  CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
`)
```

- **Both steps are required.** Passing an extension in `extensions` only makes its files available to Postgres; `CREATE EXTENSION` still has to run once per database. Skipping the first step makes `CREATE EXTENSION` fail because Postgres cannot find the extension's files.
- **Import name vs SQL name:** the import uses underscores (`uuid_ossp`), the SQL name is whatever Postgres calls it (`"uuid-ossp"`, quoted because of the hyphen).
- **Pass the same `extensions` every time a persisted database is opened**, not only when it is created; extension binaries are loaded at startup rather than stored in the data directory.
- **Extensions cannot be added to a running instance.** To add one, close the instance and reopen the same `dataDir` with the larger `extensions` map.
- **Not needed as extensions:** `plpgsql`, full-text search, JSON / JSONB, and `gen_random_uuid()` are built in.
- **Lazy / dynamic loading:** each extension's bundle is fetched when the instance starts, and only for the extensions listed, so unused ones cost nothing. To keep rarely used extensions out of the initial JS bundle, load the module with a dynamic import before creating the instance:

```ts
const { pgcrypto } = await import('@electric-sql/pglite/contrib/pgcrypto')
const db = await PGlite.create({ extensions: { pgcrypto } })
```

- Available contrib modules include `amcheck`, `auto_explain`, `bloom`, `btree_gin`, `btree_gist`, `citext`, `cube`, `earthdistance`, `file_fdw`, `fuzzystrmatch`, `hstore`, `intarray`, `isn`, `lo`, `ltree`, `pageinspect`, `pg_stat_statements`, `pg_trgm`, `pgcrypto`, `seg`, `tablefunc`, `tcn`, `unaccent`, and `uuid_ossp`. Check the [Extensions Catalog](https://pglite.dev/extensions/) for the full list before telling a user an extension is unsupported.

## External WASM Extensions (`pgvector`, PostGIS, etc.)

- Install dedicated extension packages such as `@electric-sql/pglite-pgvector` (`import { vector } from '@electric-sql/pglite-pgvector'`), `@electric-sql/pglite-postgis`, and `@electric-sql/pglite-age`.

- Keep each extension package on a version released alongside the installed `@electric-sql/pglite`; mismatched versions can fail to load.

`pgvector`:

```ts
import { PGlite } from '@electric-sql/pglite'
import { vector } from '@electric-sql/pglite-pgvector'

const db = await PGlite.create({ extensions: { vector } })

await db.exec(`
  CREATE EXTENSION IF NOT EXISTS vector;
  CREATE TABLE IF NOT EXISTS items (
    id serial PRIMARY KEY,
    content text,
    embedding vector(3)
  );
  CREATE INDEX IF NOT EXISTS items_embedding_idx
    ON items USING hnsw (embedding vector_cosine_ops);
`)

await db.query('INSERT INTO items (content, embedding) VALUES ($1, $2)', [
  'hello',
  JSON.stringify([0.1, 0.2, 0.3]),
])

const nearest = await db.query<{ id: number; content: string; distance: number }>(
  `SELECT id, content, embedding <=> $1 AS distance
   FROM items ORDER BY distance LIMIT 5`,
  [JSON.stringify([0.1, 0.2, 0.25])],
)
```

- Pass vectors as their text form (`'[0.1,0.2,0.3]'`, i.e. `JSON.stringify(array)`); a raw JS array is serialized as a Postgres array, not a `vector`.
- Operators: `<->` L2 distance, `<=>` cosine distance, `<#>` negative inner product. The SQL extension name is `vector`, not `pgvector`.

PostGIS:

```ts
import { PGlite } from '@electric-sql/pglite'
import { postgis } from '@electric-sql/pglite-postgis'

const db = await PGlite.create({ extensions: { postgis } })

await db.exec(`
  CREATE EXTENSION IF NOT EXISTS postgis;
  CREATE TABLE IF NOT EXISTS places (
    id serial PRIMARY KEY,
    name text,
    geom geometry(Point, 4326)
  );
  CREATE INDEX IF NOT EXISTS places_geom_idx ON places USING gist (geom);
`)

const nearby = await db.query(
  `SELECT name FROM places
   WHERE ST_DWithin(geom::geography, ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography, $3)`,
  [-0.1276, 51.5072, 1000],
)
```

- The PostGIS bundle is large (about 20 MB); in the browser, load it with a dynamic import and only on the pages that need it.

Apache AGE:

- `import { age } from '@electric-sql/pglite-age'`, then `CREATE EXTENSION IF NOT EXISTS age;`. AGE functions live in the `ag_catalog` schema and are not on the search path: either qualify them (`ag_catalog.create_graph('g')`, `ag_catalog.cypher(...)`) or run `SET search_path = ag_catalog, "$user", public;`. Cypher calls need a column definition list: `SELECT * FROM ag_catalog.cypher('g', $$ MATCH (n) RETURN n $$) AS (n ag_catalog.agtype);`. `load_labels_from_file()` is unavailable.

Other ported extensions follow the same pattern (install the package, pass its export in `extensions`, run `CREATE EXTENSION`):

| Package | Import | Purpose |
| --- | --- | --- |
| `@electric-sql/pglite-pg_textsearch` | `pg_textsearch` | BM25 ranked full-text search |
| `@electric-sql/pglite-pg_ivm` | `pg_ivm` | Incrementally maintained materialized views |
| `@electric-sql/pglite-pgmq` | `pgmq` | Message queue |
| `@electric-sql/pglite-pg_partman` | `pg_partman` | Partition management |
| `@electric-sql/pglite-pg_uuidv7` | `pg_uuidv7` | UUIDv7 generation |
| `@electric-sql/pglite-pg_hashids` | `pg_hashids` | Short hash IDs |
| `@electric-sql/pglite-pgtap` | `pgtap` | SQL unit testing |
| `@electric-sql/pglite-hypopg` | `hypopg` | Hypothetical indexes |

- An extension that is not in the catalog has to be ported and compiled to WASM first; it cannot be installed from SQL or PGXN at run time. Point the user to [Extension Development](https://pglite.dev/extensions/development) rather than attempting it inline.

## Compatibility When Moving to Cloud Postgres

- Before dumping a PGlite database to a cloud or managed Postgres provider (such as Neon), confirm the target host supports every extension enabled in `pg_extension`. See [Moving to Cloud Postgres](moving-to-cloud-postgres.md).
