import { createFromSource } from "fumadocs-core/search/server";

import { source } from "@/lib/source";

/** Docs search for the ⌘K dialog. */
export const searchServer = createFromSource(source, {
  language: "english",
});
