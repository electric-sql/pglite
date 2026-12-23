// Copies PGlite's HTML examples, the benchmark runners and the PGlite build
// they load from this workspace into public/. Runs before `pnpm dev` and
// `pnpm build`. The copies are gitignored: the examples and the benchmark
// live in packages/, and the build is 30 MB of wasm, data and extension
// tarballs.
//
// The PGlite packages are workspace links, so build them first (or download
// CI's build, see AGENTS.md).
//
//   pnpm copy:pglite
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

const WORKSPACE = "..";
const pkg = (name, ...rest) => path.join("node_modules", name, ...rest);

/** Types, CommonJS and source maps the browser never asks for. */
const notForBrowsers = (file) => !/\.(?:d\.c?ts|cjs|cjs\.map)$/u.test(file);
const noTarballs = (file) => notForBrowsers(file) && !file.endsWith(".tar.gz");

/**
 * The old site served the PGlite release folder at its root: the core build
 * files and every contrib extension's tarball. They're the same files as in
 * PGlite's dist.
 */
const PGLITE_DIST = pkg("@electric-sql/pglite", "dist");
const ROOT_FILES = existsSync(PGLITE_DIST)
  ? readdirSync(PGLITE_DIST).filter((file) => file.endsWith(".tar.gz"))
  : [];

/** The examples and benchmark runners, from their packages' sources. */
const SOURCES = [
  {
    from: path.join(WORKSPACE, "packages/pglite/examples"),
    // pglite-tools is a symlink there; the build copy below fills it in.
    include: /^[^/]+\.(?:html|js|css)$/u,
    to: "public/examples",
  },
  {
    from: path.join(WORKSPACE, "packages/benchmark/src"),
    include: /^[^/]+\.(?:html|js|css|sql)$/u,
    to: "public/benchmark",
  },
];

const COMLINK_UNPKG = "https://unpkg.com/comlink/dist/esm/comlink.mjs";

/**
 * Changes to the sources so they load from what this site serves. Each one
 * must match, so a change in packages/ fails the build instead of leaving a
 * broken example.
 */
const REWRITES = [
  {
    // The REPL web component is copied next to the examples.
    files: ["public/examples/repl.html", "public/examples/repl-idb.html"],
    from: "../../pglite-repl/dist-webcomponent/Repl.js",
    to: "./pglite-repl/Repl.js",
  },
  {
    // comlink is copied from node_modules instead of loaded from unpkg.
    files: [
      "public/benchmark/benchmarks.js",
      "public/benchmark/benchmarks-worker.js",
      "public/benchmark/rtt.js",
      "public/benchmark/rtt-worker.js",
    ],
    from: COMLINK_UNPKG,
    to: "./comlink.mjs",
  },
  {
    // `/benchmark` without a slash must still resolve the runner's scripts.
    files: ["public/benchmark/index.html", "public/benchmark/rtt.html"],
    from: "<head>",
    to: '<head>\n    <base href="/benchmark/" />',
  },
];

/** The PGlite build the examples and benchmark load. */
const BUILD = [
  // The PGlite build, with contrib extensions, at /dist/. All of it, types
  // and CommonJS included, as the old site served.
  {
    from: pkg("@electric-sql/pglite", "dist"),
    to: "public/dist",
  },
  // pgvector, where the examples import it: /dist/vector/index.js.
  {
    filter: notForBrowsers,
    from: pkg("@electric-sql/pglite-pgvector", "dist"),
    to: "public/dist/vector",
  },
  // pg_dump, where pg_dump.html imports it. All of it, as the old site served.
  {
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
  // wa-sqlite as the benchmark package installs it (from GitHub).
  {
    from: path.join(WORKSPACE, "packages/benchmark/node_modules/wa-sqlite/src"),
    to: "public/benchmark/wa-sqlite/src",
  },
  {
    from: path.join(
      WORKSPACE,
      "packages/benchmark/node_modules/wa-sqlite/dist"
    ),
    to: "public/benchmark/wa-sqlite/dist",
  },
  {
    from: pkg("comlink", "dist", "esm", "comlink.mjs"),
    to: "public/benchmark/comlink.mjs",
  },
  // The old site served the core build files and the contrib tarballs at
  // its root too.
  ...[
    "pglite.wasm",
    "pglite.data",
    "pglite.js",
    "initdb.wasm",
    "initdb.js",
    ...ROOT_FILES,
  ].map((file) => ({
    from: pkg("@electric-sql/pglite", "dist", file),
    to: `public/${file}`,
  })),
];

for (const { from } of [...SOURCES, ...BUILD]) {
  if (!existsSync(from)) {
    throw new Error(
      `${from} is missing. Run \`pnpm install\` and build the PGlite packages first (see AGENTS.md).`
    );
  }
}

/** Marks each page as copied. Scripts stay byte for byte: the examples show their own source. */
const htmlHeader = (source) =>
  `<!-- Copied from ${source} by scripts/copy-pglite-build.mjs. Edit it there. -->\n`;

const render = (file, source, text) => {
  if (path.extname(file) !== ".html") {
    return text;
  }
  // Keep a doctype first, so the header doesn't drop the page into quirks mode.
  const doctype = /^<!doctype html>\s*/iu.exec(text);
  return doctype
    ? `${doctype[0]}${htmlHeader(source)}${text.slice(doctype[0].length)}`
    : `${htmlHeader(source)}${text}`;
};

/** Output path → { source, text }. */
const outputs = new Map();
for (const { from, include, to } of SOURCES) {
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    if (entry.isFile() && include.test(entry.name)) {
      outputs.set(path.join(to, entry.name), {
        source: path.relative(WORKSPACE, path.join(from, entry.name)),
        text: readFileSync(path.join(from, entry.name), "utf-8"),
      });
    }
  }
}

for (const { files, from, to } of REWRITES) {
  for (const file of files) {
    const output = outputs.get(file);
    if (!output?.text.includes(from)) {
      throw new Error(
        `${file} no longer contains ${JSON.stringify(from)}. Update REWRITES in scripts/copy-pglite-build.mjs.`
      );
    }
    output.text = output.text.replaceAll(from, to);
  }
}

for (const { to } of SOURCES) {
  rmSync(to, { force: true, recursive: true });
  mkdirSync(to, { recursive: true });
}
for (const { to } of BUILD) {
  rmSync(to, { force: true, recursive: true });
}

for (const [file, { source, text }] of outputs) {
  writeFileSync(file, render(file, source, text));
}

for (const { filter, from, to } of BUILD) {
  mkdirSync(path.dirname(to), { recursive: true });
  cpSync(from, to, {
    dereference: true,
    filter: filter ? (source) => filter(source) : undefined,
    recursive: true,
  });
}

process.stdout.write(
  `Copied ${outputs.size} example and benchmark files and the PGlite build (${BUILD.length} paths) into public/.\n`
);
