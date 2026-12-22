// Copies PGlite's HTML examples and benchmark runners from the pglite repo
// into public/examples and public/benchmark. The pglite repo owns them; this
// site serves them. The PGlite build they load is copied from node_modules at
// build time by scripts/copy-pglite-build.mjs.
//
//   pnpm sync:examples           # fetches PGLITE_COMMIT from GitHub
//   pnpm sync:examples --check   # fails when the committed copy is stale
//
// After upgrading @electric-sql/pglite, point PGLITE_COMMIT at the pglite
// commit that released that version, then sync.
import {
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

/** The "Version Packages" commit that released @electric-sql/pglite 0.6.3. */
const PGLITE_VERSION = "0.6.3";
const PGLITE_COMMIT = "d20cb1b775574745dcaa84e34b68196b875f0f4b";
const REPO = "electric-sql/pglite";

/** Where each directory in the pglite repo goes, and which files to take. */
const SOURCES = [
  {
    from: "packages/pglite/examples/",
    // pglite-tools is a symlink in the repo; the build copy fills it in.
    include: /^[^/]+\.(?:html|js|css)$/u,
    to: "public/examples",
  },
  {
    from: "packages/benchmark/src/",
    include: /^[^/]+\.(?:html|js|css|sql)$/u,
    to: "public/benchmark",
  },
];

const COMLINK_UNPKG = "https://unpkg.com/comlink/dist/esm/comlink.mjs";

/**
 * Changes to the pglite repo's files so they load from what this site serves.
 * Each one must match, so a change upstream fails the sync instead of
 * leaving a broken example.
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

/** Marks each page as synced. Scripts stay byte for byte: the examples show their own source. */
const htmlHeader = (source) =>
  `<!-- Synced from ${REPO}@${PGLITE_COMMIT.slice(0, 8)} ${source} by \`pnpm sync:examples\`. Edit it there. -->\n`;

const installed = JSON.parse(
  readFileSync("node_modules/@electric-sql/pglite/package.json", "utf-8")
).version;
if (installed !== PGLITE_VERSION) {
  throw new Error(
    `@electric-sql/pglite ${installed} is installed, but the examples are pinned to ${PGLITE_VERSION}. Point PGLITE_COMMIT in scripts/sync-examples.mjs at the commit that released ${installed}.`
  );
}

const github = async (url) => {
  const headers = process.env.GITHUB_TOKEN
    ? { Authorization: `Bearer ${process.env.GITHUB_TOKEN}` }
    : {};
  const response = await fetch(url, { headers });
  if (!response.ok) {
    throw new Error(`${url} answered ${response.status}`);
  }
  return response;
};

const tree = await github(
  `https://api.github.com/repos/${REPO}/git/trees/${PGLITE_COMMIT}?recursive=1`
).then((response) => response.json());

/** Output path → file contents. */
const outputs = new Map();

await Promise.all(
  SOURCES.flatMap(({ from, include, to }) =>
    tree.tree
      .filter(
        (entry) =>
          entry.type === "blob" &&
          entry.mode !== "120000" &&
          entry.path.startsWith(from) &&
          include.test(entry.path.slice(from.length))
      )
      .map(async (entry) => {
        const text = await github(
          `https://raw.githubusercontent.com/${REPO}/${PGLITE_COMMIT}/${entry.path}`
        ).then((response) => response.text());
        outputs.set(path.join(to, entry.path.slice(from.length)), {
          source: entry.path,
          text,
        });
      })
  )
);

for (const { files, from, to } of REWRITES) {
  for (const file of files) {
    const output = outputs.get(file);
    if (!output?.text.includes(from)) {
      throw new Error(
        `${file} no longer contains ${JSON.stringify(from)}. Update REWRITES in scripts/sync-examples.mjs.`
      );
    }
    output.text = output.text.replaceAll(from, to);
  }
}

const render = (file, { source, text }) => {
  if (path.extname(file) !== ".html") {
    return text;
  }
  // Keep a doctype first, so the header doesn't drop the page into quirks mode.
  const doctype = /^<!doctype html>\s*/iu.exec(text);
  return doctype
    ? `${doctype[0]}${htmlHeader(source)}${text.slice(doctype[0].length)}`
    : `${htmlHeader(source)}${text}`;
};

/** Synced files in an output directory, skipping the copied build. */
const committedFiles = ({ include, to }) =>
  readdirSync(to, { withFileTypes: true })
    .filter((entry) => entry.isFile() && include.test(entry.name))
    .map((entry) => path.join(to, entry.name));

const rendered = new Map(
  [...outputs].map(([file, output]) => [file, render(file, output)])
);

if (process.argv.includes("--check")) {
  const existing = SOURCES.flatMap((source) => committedFiles(source));
  const stale = [
    ...[...rendered].filter(([file, text]) => {
      try {
        return readFileSync(file, "utf-8") !== text;
      } catch {
        return true;
      }
    }),
    ...existing.filter((file) => !rendered.has(file)).map((file) => [file]),
  ].map(([file]) => file);
  if (stale.length === 0) {
    process.stdout.write(
      `public/examples and public/benchmark match ${REPO}@${PGLITE_COMMIT.slice(0, 8)}.\n`
    );
  } else {
    process.stderr.write(
      `${stale.join(", ")} stale. Run \`pnpm sync:examples\`.\n`
    );
    process.exitCode = 1;
  }
} else {
  for (const source of SOURCES) {
    mkdirSync(source.to, { recursive: true });
    for (const file of committedFiles(source)) {
      rmSync(file);
    }
  }
  for (const [file, text] of rendered) {
    writeFileSync(file, text);
  }
  process.stdout.write(
    `Wrote ${rendered.size} files from ${REPO}@${PGLITE_COMMIT.slice(0, 8)}.\n`
  );
}
