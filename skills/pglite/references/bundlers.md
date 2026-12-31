# PGlite with bundlers

PGlite finds `pglite.wasm`, `initdb.wasm`, and `pglite.data` with `new URL("./file", import.meta.url)`. A bundler has to keep that pattern or let you provide the files.

## Vite

```ts
// vite.config.ts
import { defineConfig } from "vite";

export default defineConfig({
  optimizeDeps: { exclude: ["@electric-sql/pglite"] },
  // Only with the multi-tab worker: production builds need ES workers.
  worker: { format: "es" },
});
```

Import a worker with Vite's `?worker` suffix:

```ts
import { PGliteWorker } from "@electric-sql/pglite/worker";

import PGWorker from "./pglite-worker.ts?worker";

export const db = new PGliteWorker(
  new PGWorker({ type: "module", name: "pglite-worker" })
);
```

## Next.js

```ts
// next.config.ts
import type { NextConfig } from "next";

const config: NextConfig = {
  transpilePackages: [
    "@electric-sql/pglite",
    // and every PGlite extension package you import, for example:
    "@electric-sql/pglite-postgis",
  ],
  turbopack: {
    resolveAlias: {
      // Some extension packages import fs/promises behind a Node check.
      "fs/promises": { browser: "./empty.js" }, // empty.js: `export default {};`
    },
  },
};

export default config;
```

- In the browser, start PGlite in a client component, inside an effect, with a dynamic `import("@electric-sql/pglite")`, so it never runs during server rendering.
- On the server (route handlers, server actions), import it normally. Keep one instance in a module and reuse it across requests.

## esbuild, and bundlers without `new URL(…, import.meta.url)`

Copy the three files from `node_modules/@electric-sql/pglite/dist/` to your public directory, then:

```ts
import { PGlite } from "@electric-sql/pglite";

const [pgliteWasmModule, initdbWasmModule, fsBundle] = await Promise.all([
  WebAssembly.compileStreaming(fetch("/pglite.wasm")),
  WebAssembly.compileStreaming(fetch("/initdb.wasm")),
  fetch("/pglite.data").then((response) => response.blob()),
]);

const db = await PGlite.create({
  pgliteWasmModule,
  initdbWasmModule,
  fsBundle,
});
```

The same options work in edge runtimes that can't fetch package files.

More bundlers (webpack, Nuxt and Nitro, and others): https://pglite.dev/docs/bundler-support.md
