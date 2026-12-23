import "server-only";
import { pglite } from "@/lib/pglite";

import { AGENT_PATHS, absoluteUrl, DOCS_MCP_NAME, skillFileUrl } from "./agent";
import { DISCOVERY_LINK_PATHS as DISCOVERY_PATHS } from "./discovery-links";
import { siteConfig } from "./shared";
import { getSkills } from "./skills";

/*
 * The machine-readable discovery documents, built from the facts in
 * lib/agent.ts, as neon.com builds its own in src/constants/agent-discovery.js.
 * `pnpm check:agents` fetches each one and checks it against these facts.
 */

const { host } = new URL(siteConfig.url);

/** The MCP server card extension (SEP-2127). Versioned by its /vN/ segment. */
const SERVER_CARD_SCHEMA =
  "https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json";

export { DISCOVERY_LINK_PATHS as DISCOVERY_PATHS } from "./discovery-links";

const docsMcpDescription =
  "Search and read the PGlite docs, and find PGlite extensions, over MCP. No authentication required.";

const icons = [
  {
    mimeType: "image/svg+xml",
    sizes: ["any"],
    src: absoluteUrl("/icon.svg"),
  },
];

/**
 * /.well-known/mcp/server-card.json, for the docs MCP server. It carries the
 * fields of the SEP-2127 card, Mintlify's card (`transport`), and
 * integrations.sh (`url`, `authentication`). No `tools`: clients read the live
 * tools/list, and a copy here would drift.
 */
export const buildDocsMcpServerCard = () => {
  const url = absoluteUrl(AGENT_PATHS.mcp);
  return {
    $schema: SERVER_CARD_SCHEMA,
    authentication: { type: "none" },
    description: docsMcpDescription,
    icons,
    name: `dev.pglite/${DOCS_MCP_NAME}`,
    remotes: [{ type: "streamable-http", url }],
    serverInfo: { name: DOCS_MCP_NAME, version: pglite.version },
    title: "PGlite Docs",
    transport: "http",
    url,
    version: pglite.version,
    websiteUrl: absoluteUrl("/docs/agents"),
  };
};

/** /.well-known/ai-catalog.json (https://ai-catalog.io): the docs MCP server and every skill. */
export const buildAiCatalog = () => ({
  entries: [
    {
      description: docsMcpDescription,
      displayName: "PGlite Docs MCP Server",
      identifier: `urn:air:${host}:mcp:${DOCS_MCP_NAME}`,
      tags: ["postgres", "pglite", "docs", "mcp"],
      type: "application/mcp-server-card+json",
      url: absoluteUrl(DISCOVERY_PATHS.docsMcpCard),
    },
    ...getSkills().map((skill) => ({
      description: skill.description,
      displayName: skill.name === "pglite" ? "PGlite" : skill.name,
      identifier: `urn:air:${host}:skill:${skill.name}`,
      tags: ["postgres", "pglite", "wasm", "skill"],
      type: "application/agent-skills+md",
      url: absoluteUrl(skillFileUrl(skill.name, "SKILL.md")),
    })),
  ],
  host: {
    displayName: siteConfig.name,
    documentationUrl: absoluteUrl("/docs"),
    identifier: host,
    logoUrl: absoluteUrl("/icon.svg"),
  },
  specVersion: "1.0",
});
