import type { Metadata } from "next";

import { ReplPlayground } from "@/components/repl/repl-playground";
import type { PlaygroundExtension } from "@/components/repl/repl-playground";
import { extensions } from "@/lib/extensions";

export const metadata: Metadata = {
  alternates: { canonical: "/repl" },
  description:
    "Try PGlite in your browser: a Postgres REPL with a database saved in IndexedDB, autocomplete, psql's \\d commands, and any extension you turn on.",
  title: "REPL playground",
};

/** The Postgres extensions the playground can turn on, as the old one listed them. */
const playgroundExtensions: PlaygroundExtension[] = extensions
  .filter(
    (extension) =>
      extension.tags?.includes("postgres extension") && extension.importName
  )
  .map((extension) => ({
    description: extension.shortDescription ?? "",
    importName: extension.importName ?? "",
    name: extension.name,
  }));

const Page = () => <ReplPlayground extensions={playgroundExtensions} />;

export default Page;
