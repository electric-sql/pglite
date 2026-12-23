import { defineConfig } from "oxfmt";
import ultracite from "ultracite/oxfmt";

export default defineConfig({
  ...ultracite,
  ignorePatterns: [
    ...(ultracite.ignorePatterns ?? []),
    // The catalog keeps the VitePress copy's formatting; the loaders are
    // generated, and the facts are measured at build time.
    "lib/extensions-data.ts",
    "lib/extension-loaders.ts",
    "lib/pglite-facts.json",
    // PGlite's examples and benchmark, and the PGlite build they load,
    // copied from the workspace by `pnpm copy:pglite`.
    "public/examples/**",
    "public/benchmark/**",
    "public/dist/**",
    "public/*.js",
  ],
});
