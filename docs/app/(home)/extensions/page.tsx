import type { Metadata } from "next";

import { CatalogFilter } from "@/components/extensions/catalog-filter";
import type { CatalogEntry } from "@/components/extensions/catalog-filter";
import { ExtensionCard } from "@/components/extensions/extension-card";
import { Container, LinkButton } from "@/components/landing/primitives";
import {
  EXTENSION_TAGS,
  extensionDescription,
  extensions,
  extensionSlug,
  sortedExtensions,
} from "@/lib/extensions";

export const metadata: Metadata = {
  alternates: {
    canonical: "/extensions",
    types: { "text/markdown": "/extensions.md" },
  },
  description: `${extensions.length} Postgres extensions and PGlite plugins, from pgvector and PostGIS to the contrib modules, with how to install and load each one.`,
  title: "Extensions",
};

const Page = () => {
  const entries: CatalogEntry[] = sortedExtensions().map((extension) => ({
    name: extension.name,
    node: <ExtensionCard extension={extension} />,
    search: [
      extension.name,
      extension.shortDescription ?? "",
      extensionDescription(extension),
    ]
      .join(" ")
      .toLowerCase(),
    slug: extensionSlug(extension),
    tags: [...(extension.tags ?? [])],
  }));
  const tags = EXTENSION_TAGS.map((name) => ({
    count: extensions.filter((extension) => extension.tags?.includes(name))
      .length,
    name,
  }));

  return (
    <div className="pt-28 pb-20 md:pt-36">
      <Container>
        <p className="eyebrow">Extension catalog</p>
        <h1 className="text-display tracking-display text-foreground mt-4 font-medium">
          Extensions
        </h1>
        <p className="text-body-lg text-muted-foreground mt-5 max-w-2xl text-pretty">
          PGlite runs Postgres extensions, and has a plugin API for adding to
          PGlite&apos;s own interface. Each one loads only when you pass it to
          PGlite.
        </p>
        <div className="mt-6 flex flex-wrap gap-2">
          <LinkButton href="/docs/extensions/development" variant="outline">
            Build an extension
          </LinkButton>
          <LinkButton href="/repl" variant="ghost">
            Try them in the REPL
          </LinkButton>
        </div>
        <div className="mt-14">
          <CatalogFilter entries={entries} tags={tags} />
        </div>
      </Container>
    </div>
  );
};

export default Page;
