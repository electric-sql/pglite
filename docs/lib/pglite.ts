import facts from "@/lib/pglite-facts.json";

/**
 * Numbers about PGlite that the site states, measured from the installed
 * package by `pnpm facts`. CI fails when they go stale.
 */
export const pglite = {
  /** The browser runtime (WASM, data, and initdb), gzipped. */
  gzippedMb: facts.gzippedMb,
  postgresMajor: facts.postgresMajor,
  version: facts.version,
} as const;
