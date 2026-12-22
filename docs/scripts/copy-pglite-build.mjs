// Copies the PGlite build that the examples and benchmark load from
// node_modules into public/. Runs before `pnpm dev` and `pnpm build`. The
// copies are gitignored: they're 30 MB of wasm, data and extension tarballs
// that the installed packages already pin.
//
//   pnpm copy:pglite
import { cpSync, existsSync, mkdirSync, rmSync } from "node:fs";
import path from "node:path";

const pkg = (name, ...rest) => path.join("node_modules", name, ...rest);

/** Types, CommonJS and source maps the browser never asks for. */
const notForBrowsers = (file) => !/\.(?:d\.c?ts|cjs|cjs\.map)$/u.test(file);
const noTarballs = (file) => notForBrowsers(file) && !file.endsWith(".tar.gz");

const COPIES = [
  // The PGlite build, with contrib extensions, at /dist/.
  {
    filter: notForBrowsers,
    from: pkg("@electric-sql/pglite", "dist"),
    to: "public/dist",
  },
  // pgvector, where the examples import it: /dist/vector/index.js.
  {
    filter: notForBrowsers,
    from: pkg("@electric-sql/pglite-pgvector", "dist"),
    to: "public/dist/vector",
  },
  // pg_dump, where pg_dump.html imports it.
  {
    filter: notForBrowsers,
    from: pkg("@electric-sql/pglite-tools", "dist"),
    to: "public/examples/pglite-tools",
  },
  // The REPL web component for repl.html and repl-idb.html.
  {
    from: pkg("@electric-sql/pglite-repl", "dist-webcomponent", "Repl.js"),
    to: "public/examples/pglite-repl/Repl.js",
  },
  // The benchmark loads its own copy of PGlite, wa-sqlite and comlink.
  {
    filter: noTarballs,
    from: pkg("@electric-sql/pglite", "dist"),
    to: "public/benchmark/pglite",
  },
  { from: pkg("wa-sqlite", "src"), to: "public/benchmark/wa-sqlite/src" },
  { from: pkg("wa-sqlite", "dist"), to: "public/benchmark/wa-sqlite/dist" },
  {
    from: pkg("comlink", "dist", "esm", "comlink.mjs"),
    to: "public/benchmark/comlink.mjs",
  },
  // The old site served the core build files at its root too.
  ...[
    "pglite.wasm",
    "pglite.data",
    "pglite.js",
    "initdb.wasm",
    "initdb.js",
  ].map((file) => ({
    from: pkg("@electric-sql/pglite", "dist", file),
    to: `public/${file}`,
  })),
];

for (const { from, to } of COPIES) {
  if (!existsSync(from)) {
    throw new Error(`${from} is missing. Run \`pnpm install\`.`);
  }
  rmSync(to, { force: true, recursive: true });
}

for (const { filter, from, to } of COPIES) {
  mkdirSync(path.dirname(to), { recursive: true });
  cpSync(from, to, {
    dereference: true,
    filter: filter ? (source) => filter(source) : undefined,
    recursive: true,
  });
}

process.stdout.write(
  `Copied the PGlite build into public/ (${COPIES.length} paths).\n`
);
