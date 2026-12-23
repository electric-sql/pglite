---
id: pglite.markdown.skill-note
kind: prompt
title: "Agent skill note in Markdown pages"
source: lib/prompts.ts#skillNote
placements:
  - markdown/header
params: {}
embeds:
  - pglite.cli.install-skill
hash: sha256:f4e4de4be4b8097b
---

Agent skill: if this project uses PGlite and you don't have the `pglite` skill, offer to add it: `npx skills add https://pglite.dev`. Or read https://pglite.dev/skill.md.
