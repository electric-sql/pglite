import { ArrowRightIcon } from "@phosphor-icons/react/dist/ssr";

import { Container, LinkButton } from "@/components/landing/primitives";
import { SectionHeading } from "@/components/landing/section-heading";

/** The benchmarks' findings, as the benchmarks page states them. */
const FINDINGS = [
  {
    body: "Single-row inserts and updates are faster in PGlite than in wa-sqlite, thanks to Postgres's write-ahead log.",
    title: "Fast writes",
  },
  {
    body: "In memory, wa-sqlite is faster, as a simpler database should be. PGlite stays within the gap between native SQLite and native Postgres.",
    title: "In-memory reads",
  },
  {
    body: "Flushing to IndexedDB is slow in any browser. Relaxed durability skips the wait for writes that can afford it.",
    title: "Tunable durability",
  },
] as const;

export const BenchmarksTeaser = () => (
  <section
    aria-labelledby="benchmarks-title"
    className="py-section border-divider border-t"
  >
    <Container className="grid gap-12 lg:grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)]">
      <div className="flex flex-col items-start gap-8">
        <SectionHeading
          eyebrow="Benchmarks"
          id="benchmarks-title"
          title="Measured against SQLite in WASM."
        >
          Round-trip times and the SQLite speed test suite, run against
          wa-sqlite and native baselines.
        </SectionHeading>
        <LinkButton href="/docs/benchmarks" variant="outline">
          See the benchmarks
          <ArrowRightIcon aria-hidden="true" />
        </LinkButton>
      </div>
      <dl className="grid gap-8 sm:grid-cols-3 lg:pt-10">
        {FINDINGS.map((finding) => (
          <div className="border-border border-t pt-5" key={finding.title}>
            <dt className="text-foreground font-medium">{finding.title}</dt>
            <dd className="text-muted-foreground mt-2 text-sm leading-relaxed">
              {finding.body}
            </dd>
          </div>
        ))}
      </dl>
    </Container>
  </section>
);
