/**
 * Pages that moved when the docs left VitePress. Every old pglite.dev URL
 * keeps working; `pnpm check:links` checks the list. `next.config.ts`
 * redirects them, and `proxy.ts` leaves them to those redirects.
 */
export const MOVED_PAGES = [
  { destination: "/docs/benchmarks", source: "/benchmarks" },
  { destination: "/docs/examples", source: "/examples" },
  { destination: "/docs/debugging", source: "/debugging" },
  {
    destination: "/docs/extensions/development",
    source: "/extensions/development",
  },
  { destination: "/docs/extensions/age", source: "/extensions/age" },
  { destination: "/docs", source: "/docs/index" },
  // Never a page, but the @electric-sql/pglite-react README links to it.
  {
    destination: "/docs/framework-hooks/react",
    source: "/docs/framework-hooks",
  },
  // The psql-in-the-browser page (#1297) didn't move over; the REPL is the
  // closest thing here.
  { destination: "/repl", source: "/psql" },
] as const;
