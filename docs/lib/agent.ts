import { render, toText } from "@copybook/core";

import { addDocsMcp, installSkill } from "./prompts";
import { siteConfig } from "./shared";

/**
 * Every agent-facing URL on the site, in one place. Routes, llms.txt, the
 * Markdown headers, and the discovery files build from these, so they can't
 * drift apart. `pnpm check:agents` checks each one on a running site.
 */
export const AGENT_PATHS = {
  extensionsMarkdown: "/extensions.md",
  homeMarkdown: "/index.md",
  llms: "/llms.txt",
  llmsFull: "/llms-full.txt",
  mcp: "/mcp",
  /** A short URL for the main skill. */
  skillShortcut: "/skill.md",
  /** The format the `npx skills` CLI reads (v0.1.0). */
  skillsCliIndex: "/.well-known/skills/index.json",
  /** agentskills.io discovery 0.2.0. */
  skillsIndex: "/.well-known/agent-skills/index.json",
} as const;

/** The site's main skill. */
export const MAIN_SKILL = "pglite";

export const skillFileUrl = (name: string, file: string) =>
  `/.well-known/agent-skills/${name}/${file}`;

/** The skill with its references, zipped, for installers. */
export const skillArchiveUrl = (name: string) =>
  `/.well-known/agent-skills/${name}.zip`;

/** The docs MCP server's name, as clients list it. */
export const DOCS_MCP_NAME = "pglite-docs";

export const absoluteUrl = (path: string) => `${siteConfig.url}${path}`;

/** How each client connects to the docs MCP server. */
export const docsMcp = () => {
  const url = absoluteUrl(AGENT_PATHS.mcp);
  return {
    claude: toText(render(addDocsMcp)),
    codex: `codex mcp add ${DOCS_MCP_NAME} --url ${url}`,
    json: JSON.stringify({ mcpServers: { [DOCS_MCP_NAME]: { url } } }, null, 2),
    url,
  };
};

/** Installs the PGlite skill with the `skills` CLI, from this site's discovery files. */
export const skillInstallCommand = () => toText(render(installSkill));
