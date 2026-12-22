import { extensions } from "@/lib/extensions";
import { pglite } from "@/lib/pglite";

/** The landing page's pitch, shared by the page and its Markdown at /index.md. */
export const HOME = {
  description:
    "PGlite is real Postgres compiled to WASM. Run a full database in the browser, Node.js, Bun or Deno, with no server to install, and persist it, extend it, and query it live.",
  headline: "Postgres, embedded anywhere.",
} as const;

/** Six things PGlite does, each with the docs page that explains it. */
export const FEATURES = [
  {
    body: `Postgres ${pglite.postgresMajor} itself, compiled to WASM, with no Linux VM or emulation underneath. The same SQL, types, and planner you ship to production.`,
    href: "/docs/about",
    id: "real",
    title: "Real Postgres",
  },
  {
    body: `About ${pglite.gzippedMb}MB gzipped for the whole database, with nothing else to download. Start one per tab, per test, or per user.`,
    href: "/docs/benchmarks",
    id: "lightweight",
    title: "Lightweight",
  },
  {
    body: "The browser, Node.js, Bun, and Deno, from one package with no native dependencies. Run it in a web worker and share it across tabs.",
    href: "/docs/bundler-support",
    id: "everywhere",
    title: "Runs everywhere",
  },
  {
    body: "Keep data in memory, or persist it to IndexedDB, OPFS, or the file system. Dump and load a data directory as a tarball.",
    href: "/docs/filesystems",
    id: "persistent",
    title: "Persistent",
  },
  {
    body: `${extensions.length} extensions, from pgvector and PostGIS to pgcrypto and the contrib modules, loaded only when you ask for them.`,
    href: "/extensions",
    id: "extendable",
    title: "Extendable",
  },
  {
    body: "Live queries re-run when their tables change, and incremental ones send only the rows that changed. Hooks for React and Vue, and sync to keep it current with a server.",
    href: "/docs/live-queries",
    id: "reactive",
    title: "Reactive",
  },
] as const;

export type FeatureId = (typeof FEATURES)[number]["id"];

/** Where PGlite fits, each with the docs page to start from. */
export const USE_CASES = [
  {
    body: "Start a fresh database in each test, in memory, with your real schema and extensions. No Docker in CI.",
    href: "/docs/orm-support",
    id: "tests",
    title: "A database per test",
  },
  {
    body: "Keep data on the device, query it with SQL, and sync it with a server so the app works offline.",
    href: "/docs/sync",
    id: "local-first",
    title: "Local-first apps",
  },
  {
    body: "Hand each agent or sandbox its own Postgres. PGlite Socket lets psql and any Postgres client connect to it.",
    href: "/docs/pglite-socket",
    id: "agents",
    title: "Sandboxes for agents",
  },
  {
    body: "Ship SQL tutorials, schema designers, and demos that run a real database in the reader's browser.",
    href: "/docs/repl",
    id: "playgrounds",
    title: "Playgrounds and demos",
  },
] as const;

export type UseCaseId = (typeof USE_CASES)[number]["id"];

/** The landing page's code samples, highlighted when the page builds. */
export const CODE_SAMPLES = [
  {
    code: `import { PGlite } from "@electric-sql/pglite";

// Persist to IndexedDB, or leave the path out for an in-memory database.
const db = new PGlite("idb://my-app");

await db.exec(\`
  create table if not exists todo (id serial primary key, task text);
  insert into todo (task) values ('Run Postgres in a tab');
\`);

const { rows } = await db.query("select * from todo");`,
    id: "browser",
    label: "Browser",
    lang: "ts",
  },
  {
    code: `import { PGlite } from "@electric-sql/pglite";

// Node.js, Bun, and Deno persist to a directory on disk.
const db = new PGlite("./pgdata");

const { rows } = await db.query(
  "select * from todo where task ilike $1",
  ["%postgres%"]
);`,
    id: "server",
    label: "Node · Bun · Deno",
    lang: "ts",
  },
  {
    code: `import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";

const db = await PGlite.create({ extensions: { vector } });

await db.exec(\`
  create extension if not exists vector;
  create table items (id serial primary key, embedding vector(3));
\`);

const nearest = await db.query(
  "select * from items order by embedding <-> $1 limit 5",
  ["[1,2,3]"]
);`,
    id: "extensions",
    label: "Extensions",
    lang: "ts",
  },
  {
    code: `import { PGlite } from "@electric-sql/pglite";
import { live } from "@electric-sql/pglite/live";
import { PGliteProvider, useLiveQuery } from "@electric-sql/pglite-react";

const db = await PGlite.create({ extensions: { live } });

const Todos = () => {
  // Re-renders whenever the todo table changes.
  const todos = useLiveQuery("select * from todo order by id", []);
  return todos?.rows.map((todo) => <p key={todo.id}>{todo.task}</p>);
};

export const App = () => (
  <PGliteProvider db={db}>
    <Todos />
  </PGliteProvider>
);`,
    id: "react",
    label: "React",
    lang: "tsx",
  },
  {
    code: `import { createPgConfig } from "@electric-sql/pglite/node-postgres";
import { Client } from "pg";

// Hand PGlite to anything built on node-postgres: ORMs, migrations, tests.
const client = new Client(createPgConfig());
await client.connect();

const { rows } = await client.query("select now()");`,
    id: "node-postgres",
    label: "node-postgres",
    lang: "ts",
  },
] as const;

/** The extensions the landing page shows, by catalog name, in order. */
export const SHOWCASE_EXTENSIONS = [
  "pgvector",
  "PostGIS",
  "Apache AGE",
  "pgmq",
  "pg_textsearch",
  "pg_ivm",
  "pgcrypto",
  "pg_trgm",
  "pg_partman",
  "pgtap",
  "hypopg",
  "pg_uuidv7",
] as const;
