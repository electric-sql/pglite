import defaultMdxComponents from "fumadocs-ui/mdx";
import type { MDXComponents } from "mdx/types";

import {
  DocsMcpCommand,
  MoveToNeonPrompt,
  SetupPrompt,
  SkillInstall,
} from "@/components/docs/agent-commands";
import { GzippedSize } from "@/components/docs/pglite-facts";
import { ReplDemo } from "@/components/docs/repl-demo";

export const getMDXComponents = (components?: MDXComponents) =>
  ({
    ...defaultMdxComponents,
    DocsMcpCommand,
    GzippedSize,
    MoveToNeonPrompt,
    ReplDemo,
    SetupPrompt,
    SkillInstall,
    ...components,
  }) satisfies MDXComponents;

export const useMDXComponents = getMDXComponents;

declare global {
  type MDXProvidedComponents = ReturnType<typeof getMDXComponents>;
}
