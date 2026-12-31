import {
  AGENT_PATHS,
  absoluteUrl,
  docsMcp,
  skillInstallCommand,
} from "@/lib/agent";
import { extensions } from "@/lib/extensions";
import { pglite } from "@/lib/pglite";
import { installCommand, siteConfig } from "@/lib/shared";
import { docsLlms } from "@/lib/source";

export const revalidate = false;

const TITLE = /^# .*\n/u;
const DOCS_LINK = /\]\(\/docs[^)]*\)/gu;

/**
 * Agents fetch this file on its own, so it says what PGlite is and links
 * to each page's Markdown with an absolute URL.
 */
export const GET = async () => {
  const index = await docsLlms.index();
  const header = `# ${siteConfig.name}

> ${siteConfig.metaDescription}

PGlite ${pglite.version} runs Postgres ${pglite.postgresMajor}. Install it with \`${installCommand}\`, then:

\`\`\`ts
import { PGlite } from "@electric-sql/pglite";

const db = new PGlite(); // in memory; "idb://name" in a browser, or a directory in Node, Bun, and Deno
const { rows } = await db.query("select 'Hello world' as message");
\`\`\`

Every page in one file: ${absoluteUrl(AGENT_PATHS.llmsFull)}

Extensions (${extensions.length}), with how to install and load each: ${absoluteUrl(AGENT_PATHS.extensionsMarkdown)}

The landing page as Markdown: ${absoluteUrl(AGENT_PATHS.homeMarkdown)}. Any page here also answers \`Accept: text/markdown\`.

## Agent skill

The \`pglite\` skill covers setup in each runtime, bundlers, extensions, testing, the browser, ORMs, and moving to Neon. Install it with \`${skillInstallCommand()}\`, or read ${absoluteUrl(AGENT_PATHS.skillShortcut)}.

## What agents get wrong

- Keep one PGlite instance per data directory, in one module. For several browser tabs, use the multi-tab worker.
- \`opfs-ahp://\` works only inside a Web Worker, and not in Safari. Use \`idb://\` on the main thread.
- Pass extensions to \`PGlite.create({ extensions })\`, then run \`CREATE EXTENSION\` for Postgres extensions. Install extension packages at the release that matches \`@electric-sql/pglite\`; they pin it as a peer dependency.
- Vite needs \`optimizeDeps.exclude: ["@electric-sql/pglite"]\`. Next.js needs PGlite in \`transpilePackages\`.
- PGlite has one connection. Servers that need many clients use pglite-socket in development and a Postgres server in production.
- Call \`close()\` when done; otherwise the next open runs crash recovery and SERIAL ids can skip ahead.

## Docs MCP server

List, read, and search these docs, and find extensions, over MCP at ${docsMcp().url} (no auth). Claude Code: \`${docsMcp().claude}\`

## Docs
`;

  return new Response(
    index
      .replace(TITLE, header)
      .replaceAll(
        DOCS_LINK,
        (link) => `](${siteConfig.url}${link.slice(2, -1)}.md)`
      )
  );
};
