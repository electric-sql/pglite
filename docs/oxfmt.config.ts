import { defineConfig } from "oxfmt";
import ultracite from "ultracite/oxfmt";

export default defineConfig({
  ...ultracite,
  ignorePatterns: [
    ...(ultracite.ignorePatterns ?? []),
    // Copied from the pglite repo by `pnpm sync:extensions`, byte for byte.
    "lib/extensions-data.ts",
    "lib/extension-loaders.ts",
    "lib/pglite-facts.json",
    // PGlite's own examples and benchmark, and the PGlite build that
    // `pnpm copy:pglite` copies next to them.
    "public/examples/**",
    "public/benchmark/**",
    "public/dist/**",
    "public/*.js",
  ],
});
