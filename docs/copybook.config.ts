// Copybook keeps the prompts the site shows and copies as definitions, with
// snapshots of their rendered text. See https://copybook.dev/docs.
import { defineConfig } from "@copybook/cli";

export default defineConfig({
  // Prompts and commands defined in code.
  content: ["lib/prompts.ts"],
  // Every file in public/prompts is a prompt, served at /prompts/<file>. Each
  // file is its own snapshot, and files that mention its URL count as usages.
  markdown: [
    {
      dir: "public/prompts",
      idPrefix: "pglite.prompts",
      url: "/prompts",
    },
  ],
  placements: {
    "docs/agents": {
      description: "The AI agents docs page",
      route: "/docs/agents",
    },
    "home/hero": {
      description: "The landing page hero",
      route: "/",
    },
    "home/neon": {
      description: "The PGlite and Neon section of the landing page",
      route: "/",
    },
    "llms/index": {
      description: "llms.txt",
      route: "/llms.txt",
    },
    "markdown/header": {
      description: "The header of every Markdown page",
      route: "/docs/*.md",
    },
  },
  usage: {
    include: [
      "app/**/*.{ts,tsx}",
      "components/**/*.tsx",
      "lib/**/*.ts",
      "content/**/*.mdx",
    ],
  },
});
