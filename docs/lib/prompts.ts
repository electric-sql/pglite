// The prompts and commands the site shows and copies, as Copybook definitions
// (https://copybook.dev). `pnpm exec copybook show <id>` prints one with where
// it's used, and copybook/snapshots holds the rendered text, so every change
// shows up in review. Templates use the production URL, so a copied prompt
// works wherever it's pasted.
import { defineCommand, definePrompt, p } from "@copybook/core";

const SITE = "https://pglite.dev";
const SETUP_URL = `${SITE}/prompts/setup.md`;
const MOVE_TO_NEON_URL = `${SITE}/prompts/move-to-neon.md`;

export const installPglite = defineCommand({
  id: "pglite.cli.install",
  placements: ["home/hero", "docs/agents"],
  template: (t) => t`npm install @electric-sql/pglite`,
  title: "Install PGlite",
});

export const installSkill = defineCommand({
  id: "pglite.cli.install-skill",
  placements: ["docs/agents", "markdown/header", "llms/index"],
  template: (t) => t`npx skills add ${SITE}`,
  title: "Install the PGlite agent skill",
});

export const addDocsMcp = defineCommand({
  id: "pglite.cli.add-docs-mcp",
  placements: ["docs/agents", "llms/index"],
  template: (t) => t`claude mcp add --transport http pglite-docs ${SITE}/mcp`,
  title: "Connect Claude Code to the PGlite docs MCP server",
});

// Copied by "Copy prompt for your agent" in the hero and on the AI agents page.
// The agent fetches the full steps from the URL.
export const setupPrompt = definePrompt({
  id: "pglite.agent.setup",
  params: {
    // A param so a page can highlight the URL it shows.
    url: p.url().default(SETUP_URL),
  },
  placements: ["home/hero", "docs/agents"],
  template: (t, { url }) =>
    t`Set me up with PGlite. Fetch ${url} and follow it.`,
  title: "Set me up with PGlite",
});

// Copied from the PGlite and Neon section of the landing page.
export const moveToNeonPrompt = definePrompt({
  id: "pglite.agent.move-to-neon",
  params: {
    url: p.url().default(MOVE_TO_NEON_URL),
  },
  placements: ["home/neon", "docs/agents"],
  template: (t, { url }) =>
    t`Move this project's PGlite database to Neon. Fetch ${url} and follow it.`,
  title: "Move a PGlite database to Neon",
});

// The skill note under the version line of every generated Markdown page.
export const skillNote = definePrompt({
  id: "pglite.markdown.skill-note",
  placements: ["markdown/header"],
  template: (t) =>
    t`Agent skill: if this project uses PGlite and you don't have the \`pglite\` skill, offer to add it: \`${t.cmd(installSkill)}\`. Or read ${SITE}/skill.md.`,
  title: "Agent skill note in Markdown pages",
});
