import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import { registerSearchTool, registerSourceTools } from "fumadocs-core/mcp";
import { z } from "zod";

import { AGENT_PATHS, absoluteUrl, DOCS_MCP_NAME } from "@/lib/agent";
import {
  EXTENSION_TAGS,
  extensionDescription,
  sortedExtensions,
} from "@/lib/extensions";
import { extensionMarkdown } from "@/lib/markdown";
import { pglite } from "@/lib/pglite";
import { searchServer } from "@/lib/search";
import { siteConfig } from "@/lib/shared";
import { docsLlms, source } from "@/lib/source";

const INSTRUCTIONS = `The PGlite docs (${siteConfig.url}/docs). ${siteConfig.metaDescription} Use list_pages to see every page, get_page with a URL such as /docs/api to read one as Markdown, search to find pages by keyword, and find_extensions to pick an extension and see how to install and load it. The whole catalog is also at ${absoluteUrl(AGENT_PATHS.extensionsMarkdown)}.`;

/** The catalog isn't a docs page, so list_pages can't see it; this tool can. */
const registerExtensionsTool = (server: McpServer) => {
  server.registerTool(
    "find_extensions",
    {
      description:
        "Find PGlite extensions (Postgres extensions and PGlite plugins) by name or keyword, or by tag, with how to install and load each one.",
      inputSchema: z.object({
        query: z
          .string()
          .optional()
          .describe(
            "Words to match in the name or description, such as vector or geo."
          ),
        tag: z.enum(EXTENSION_TAGS).optional(),
      }),
      title: "Find Extensions",
    },
    ({ query, tag }) => {
      const words = (query ?? "").toLowerCase().split(/\s+/u).filter(Boolean);
      const matches = sortedExtensions().filter((extension) => {
        const text =
          `${extension.name} ${extension.shortDescription ?? ""} ${extensionDescription(extension)}`.toLowerCase();
        return (
          (!tag || extension.tags?.includes(tag)) &&
          words.every((word) => text.includes(word))
        );
      });
      return {
        content: [
          {
            text:
              matches.length > 0
                ? matches.map(extensionMarkdown).join("\n\n")
                : `No extension matches. Every extension: ${absoluteUrl(AGENT_PATHS.extensionsMarkdown)}`,
            type: "text",
          },
        ],
      };
    }
  );
};

/** A stateless MCP server for the docs: list, read, and search pages, and find extensions. */
const handler = createMcpHandler(() => {
  const server = new McpServer(
    { name: DOCS_MCP_NAME, version: pglite.version },
    { instructions: INSTRUCTIONS }
  );
  registerSourceTools(server, source, docsLlms);
  registerSearchTool(server, searchServer);
  registerExtensionsTool(server);
  return server;
});

const handle = (request: Request) => handler.fetch(request);

export const DELETE = handle;
export const GET = handle;
export const POST = handle;
