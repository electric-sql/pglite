import { highlight } from "fumadocs-core/highlight";

import { CodeTabsView } from "@/components/landing/code-tabs-view";
import { Container } from "@/components/landing/primitives";
import { SectionHeading } from "@/components/landing/section-heading";
import { CODE_SAMPLES } from "@/lib/home";

/** The samples, highlighted on the server in both themes. */
const highlighted = () =>
  Promise.all(
    CODE_SAMPLES.map(async (sample) => ({
      code: sample.code,
      html: await highlight(sample.code, {
        lang: sample.lang,
        themes: { dark: "github-dark", light: "github-light" },
      }),
      id: sample.id,
      label: sample.label,
    }))
  );

export const CodeTabs = async () => {
  const samples = await highlighted();

  return (
    <section
      aria-labelledby="code-title"
      className="py-section border-divider border-t"
    >
      <Container className="grid gap-12 lg:grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)] lg:items-start">
        <SectionHeading
          className="lg:sticky lg:top-28"
          eyebrow="Get started"
          id="code-title"
          title="One import. A database."
        >
          The same API in every runtime. Query with SQL and parameters, add
          extensions as you need them, and subscribe to live results.
        </SectionHeading>
        <CodeTabsView samples={samples} />
      </Container>
    </section>
  );
};
