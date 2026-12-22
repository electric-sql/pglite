import { render, toText } from "@copybook/core";

import {
  extensionDescription,
  extensionPackage,
  extensionUsage,
  formatSize,
  sortedExtensions,
} from "@/lib/extensions";
import type { Extension } from "@/lib/extensions";
import { CODE_SAMPLES, FEATURES, HOME, USE_CASES } from "@/lib/home";
import { pglite } from "@/lib/pglite";

import { AGENT_PATHS, absoluteUrl } from "./agent";
import { neonUtm } from "./neon-utm";
import { skillNote } from "./prompts";
import { installCommand, neonUrl, siteConfig } from "./shared";

const fence = (lang: string, body: string) => `\`\`\`${lang}\n${body}\n\`\`\``;

/** Site links in Markdown are absolute, since agents fetch files on their own. */
const link = (label: string, path: string) =>
  `[${label}](${absoluteUrl(path)})`;

/** Pages with a Markdown copy link to it, which agents read more cheaply. */
const markdownPath = (path: string) => {
  if (path.startsWith("/docs")) {
    return `${path}.md`;
  }
  return path === "/extensions" ? AGENT_PATHS.extensionsMarkdown : path;
};

const docsLink = (label: string, path: string) =>
  link(label, markdownPath(path));

/**
 * The lines every Markdown page starts with, under its title: which version
 * it describes, and where the rest is.
 */
export const markdownPreamble = () =>
  `> PGlite ${pglite.version} runs Postgres ${pglite.postgresMajor}. Every page: ${absoluteUrl(AGENT_PATHS.llms)}
> ${toText(render(skillNote))}`;

/** The landing page as Markdown, at /index.md. */
export const homeMarkdown =
  () => `# ${siteConfig.name}: ${HOME.headline} (${siteConfig.url})

${markdownPreamble()}

${HOME.description}

${fence("bash", installCommand)}

## What PGlite is

${FEATURES.map((feature) => `- **${feature.title}.** ${feature.body} ${docsLink("Read more", feature.href)}`).join("\n")}

## When to use it

${USE_CASES.map((useCase) => `- **${useCase.title}.** ${useCase.body} ${docsLink("Read more", useCase.href)}`).join("\n")}

PGlite is a single-connection, embedded database. For a production server with many concurrent clients, use a Postgres server such as Neon (${neonUtm(neonUrl, "homepage")}); PGlite's pg_dump (${docsLink("pglite-tools", "/docs/pglite-tools")}) moves a database there.

## Code

${CODE_SAMPLES.map((sample) => `### ${sample.label}\n\n${fence(sample.lang, sample.code)}`).join("\n\n")}

## More

- Docs: ${docsLink("Getting started", "/docs")}, and every page at ${absoluteUrl(AGENT_PATHS.llms)}
- Extensions, with how to install and load each: ${absoluteUrl(AGENT_PATHS.extensionsMarkdown)}
- Source: https://github.com/electric-sql/pglite
`;

export const extensionMarkdown = (extension: Extension) => {
  const npmPackage = extensionPackage(extension);
  const usage = extensionUsage(extension);
  const facts = [
    extension.tags?.length ? `Tags: ${extension.tags.join(", ")}` : null,
    extension.size ? `Size: ${formatSize(extension.size)} gzipped` : null,
    extension.docs
      ? `Docs: ${extension.docs.startsWith("/") ? absoluteUrl(markdownPath(extension.docs)) : extension.docs}`
      : null,
    extension.repo ? `Source: ${extension.repo}` : null,
  ].filter((fact) => fact !== null);
  return [
    `## ${extension.name}`,
    extensionDescription(extension),
    facts.map((fact) => `- ${fact}`).join("\n"),
    npmPackage
      ? fence("bash", `npm install ${npmPackage}`)
      : "Included in `@electric-sql/pglite`; nothing else to install.",
    usage ? fence("ts", usage) : null,
  ]
    .filter(Boolean)
    .join("\n\n");
};

/** The extension catalog as Markdown, at /extensions.md. */
export const extensionsMarkdown = () => {
  const all = sortedExtensions();
  return `# PGlite extensions (${absoluteUrl("/extensions")})

${markdownPreamble()}

PGlite runs ${all.length} extensions: Postgres extensions, which also need \`CREATE EXTENSION\`, and PGlite plugins, which add to PGlite's own API. Pass each one to \`PGlite.create({ extensions })\`; it loads only then. Extension packages are versioned with PGlite, so install the release that matches your \`@electric-sql/pglite\`.

${all.map(extensionMarkdown).join("\n\n")}
`;
};
