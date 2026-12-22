// Measures the installed PGlite and writes lib/pglite-facts.json: its version,
// the Postgres major version it runs, and its runtime's gzipped size. The site
// states these numbers, so they follow the package instead of going stale.
// `--check` fails when the committed file no longer matches (CI runs it).
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { PGlite } from "@electric-sql/pglite";
// Pure JavaScript, so every machine measures the same size. Node's zlib
// differs between builds by a few hundred kilobytes on PGlite's runtime.
import { gzipSync } from "fflate";

const OUT = "lib/pglite-facts.json";
const PACKAGE_DIR = path.join("node_modules", "@electric-sql", "pglite");
/** The files a browser downloads to start PGlite. */
const RUNTIME_FILES = ["pglite.wasm", "pglite.data", "initdb.wasm"];
const BYTES_PER_MB = 1_000_000;

const { version } = JSON.parse(
  readFileSync(path.join(PACKAGE_DIR, "package.json"), "utf-8")
);

const gzippedBytes = RUNTIME_FILES.reduce(
  (sum, file) =>
    sum +
    gzipSync(
      new Uint8Array(readFileSync(path.join(PACKAGE_DIR, "dist", file))),
      { level: 9 }
    ).length,
  0
);

const db = await PGlite.create();
const { rows } = await db.query("show server_version_num");
await db.close();

const facts = {
  gzippedMb: Math.round((gzippedBytes / BYTES_PER_MB) * 10) / 10,
  postgresMajor: Math.floor(Number(rows[0].server_version_num) / 10_000),
  version,
};
const json = `${JSON.stringify(facts, null, 2)}\n`;

/** Rounding slack: the measurement itself is deterministic. */
const SIZE_TOLERANCE_MB = 0.05;

if (process.argv.includes("--check")) {
  const committed = JSON.parse(readFileSync(OUT, "utf-8"));
  const matches =
    committed.version === facts.version &&
    committed.postgresMajor === facts.postgresMajor &&
    Math.abs(committed.gzippedMb - facts.gzippedMb) <= SIZE_TOLERANCE_MB;
  if (matches) {
    process.stdout.write(`${OUT} matches PGlite ${version}.\n`);
  } else {
    process.stderr.write(
      `${OUT} is stale for PGlite ${version} (measured ${JSON.stringify(facts)}). Run \`pnpm facts\` and commit it.\n`
    );
    process.exitCode = 1;
  }
} else {
  writeFileSync(OUT, json);
  process.stdout.write(`Wrote ${OUT}: ${JSON.stringify(facts)}\n`);
}
