import { ArrowRightIcon } from "@phosphor-icons/react/dist/ssr";
import Link from "next/link";

import { Container, LinkButton } from "@/components/landing/primitives";
import { SectionHeading } from "@/components/landing/section-heading";
import { extensionPackage, extensions, extensionSlug } from "@/lib/extensions";
import type { Extension } from "@/lib/extensions";
import { SHOWCASE_EXTENSIONS } from "@/lib/home";

const showcase = SHOWCASE_EXTENSIONS.map((name) =>
  extensions.find((extension) => extension.name === name)
).filter((extension): extension is Extension => extension !== undefined);

/** Where an extension comes from: PGlite itself, or its own npm package. */
const Source = ({ extension }: { extension: Extension }) => {
  const npmPackage = extensionPackage(extension);
  return (
    <span className="text-faint text-eyebrow truncate font-mono">
      {npmPackage ?? "included in PGlite"}
    </span>
  );
};

/** A dozen of the catalog's extensions, and the way to the rest. */
export const ExtensionsShowcase = () => (
  <section
    aria-labelledby="extensions-title"
    className="py-section border-divider border-t"
  >
    <Container>
      <div className="flex flex-col justify-between gap-6 md:flex-row md:items-end">
        <SectionHeading
          eyebrow="Extensions"
          id="extensions-title"
          title="The Postgres ecosystem comes with it."
        >
          {`${extensions.length} extensions, from vector search and geospatial to graphs, queues, and full-text search. Each one loads only when you ask for it.`}
        </SectionHeading>
        <LinkButton
          className="self-start md:self-auto"
          href="/extensions"
          variant="outline"
        >
          All {extensions.length} extensions
          <ArrowRightIcon aria-hidden="true" />
        </LinkButton>
      </div>
      <ul className="bg-border border-border mt-12 grid gap-px border sm:grid-cols-2 lg:grid-cols-4">
        {showcase.map((extension) => (
          <li key={extension.name}>
            <Link
              className="bg-background hover:bg-card focus-visible:bg-card flex h-full flex-col gap-2 p-5 transition-colors outline-none"
              href={`/extensions#${extensionSlug(extension)}`}
            >
              <span className="text-foreground font-mono text-sm">
                {extension.name}
              </span>
              <span className="text-muted-foreground line-clamp-2 text-sm leading-relaxed">
                {extension.shortDescription}
              </span>
              <span className="mt-auto flex pt-2">
                <Source extension={extension} />
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </Container>
  </section>
);
