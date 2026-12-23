import { llms, loader } from "fumadocs-core/source";
import { metaSchema, pageSchema } from "fumadocs-core/source/schema";
import { defineDocs } from "fumadocs-mdx/macro";
import { z } from "zod";

import { AGENT_TEXT } from "@/components/docs/agent-commands";

import { markdownPreamble } from "./markdown";
import { pglite } from "./pglite";
import { docsRoute, siteConfig } from "./shared";

const docs = defineDocs({
  dir: "content/docs",
  docs: {
    postprocess: {
      includeProcessedMarkdown: true,
    },
    schema: pageSchema.extend({
      /** The meta description, when `description` is too short for search results. */
      metaDescription: z.string().optional(),
      /** The `<title>`, when the sidebar title is too generic on its own. */
      metaTitle: z.string().optional(),
    }),
  },
  meta: {
    schema: metaSchema,
  },
});

export const source = loader({
  baseUrl: docsRoute,
  source: docs.toFumadocsSource(),
});

const CALLOUT = /<Callout[^>]*>[\s\S]*?<\/Callout>/gu;
const CALLOUT_END = "</Callout>";

const fence = (lang: string, body: string) => `\`\`\`${lang}\n${body}\n\`\`\``;

/** Starts a list or a code block, so it can't follow the title on its line. */
const BLOCK_START = /^(?:[-*+]\s|\d+[.)]\s|```)/u;

/**
 * Keeps the callout's lines, so lists and code blocks inside it stay lists
 * and code blocks in the quote. Only the indentation they share is removed.
 */
const calloutToQuote = (tag: string) => {
  const [, afterTitle] = tag.split('title="');
  const title = afterTitle?.split('"')[0];
  const lines = tag
    .slice(tag.indexOf(">") + 1, tag.lastIndexOf(CALLOUT_END))
    .split("\n")
    .map((line) => line.trimEnd());
  while (lines[0] === "") {
    lines.shift();
  }
  while (lines.at(-1) === "") {
    lines.pop();
  }
  const indent = Math.min(
    ...lines
      .filter(Boolean)
      .map((line) => line.length - line.trimStart().length)
  );
  const body = lines.map((line) => line.slice(indent));
  if (title) {
    const label = /[.!?:]$/u.test(title) ? `**${title}**` : `**${title}.**`;
    if (body.length > 0 && !BLOCK_START.test(body[0] ?? "")) {
      body[0] = `${label} ${body[0]}`;
    } else {
      body.unshift(label, "");
    }
  }
  return body.map((line) => (line ? `> ${line}` : ">")).join("\n");
};

/** Processed Markdown keeps MDX tags, which agents can't use. Callouts become quotes. */
const toAgentMarkdown = (markdown: string) =>
  markdown
    .replaceAll(CALLOUT, calloutToQuote)
    .replaceAll("<GzippedSize />", `${pglite.gzippedMb}MB`)
    .replaceAll("<ReplDemo />", `_Interactive REPL: ${siteConfig.url}/repl_`)
    .replaceAll("<SetupPrompt />", fence("text", AGENT_TEXT.setupPrompt()))
    .replaceAll(
      "<MoveToNeonPrompt />",
      fence("text", AGENT_TEXT.moveToNeonPrompt())
    )
    .replaceAll("<SkillInstall />", fence("bash", AGENT_TEXT.installSkill()))
    .replaceAll("<DocsMcpCommand />", fence("bash", AGENT_TEXT.addDocsMcp()));

export const docsLlms = llms(source, {
  renderPage: async (
    page
  ) => `# ${page.data.title} (${siteConfig.url}${page.url})

${markdownPreamble()}

${toAgentMarkdown(await page.data.getText("processed"))}`,
});
