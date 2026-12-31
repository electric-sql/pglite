/**
 * The `Link` header the landing page, catalog, and docs send, pointing
 * agents at the discovery documents, as neon.com's pages do. Plain data, so
 * next.config.ts can import it too.
 */
export const DISCOVERY_LINK_PATHS = {
  aiCatalog: "/.well-known/ai-catalog.json",
  docsMcpCard: "/.well-known/mcp/server-card.json",
  llms: "/llms.txt",
  skillsIndex: "/.well-known/agent-skills/index.json",
} as const;

export const DISCOVERY_LINK = [
  `<${DISCOVERY_LINK_PATHS.llms}>; rel="describedby"; type="text/plain"`,
  `<${DISCOVERY_LINK_PATHS.skillsIndex}>; rel="profile"`,
  `<${DISCOVERY_LINK_PATHS.docsMcpCard}>; rel="mcp-server-card"`,
  `<${DISCOVERY_LINK_PATHS.aiCatalog}>; rel="ai-catalog"`,
].join(", ");

/** The pages that send it. */
export const DISCOVERY_LINK_SOURCES = [
  "/",
  "/docs",
  "/docs/:path*",
  "/extensions",
] as const;
