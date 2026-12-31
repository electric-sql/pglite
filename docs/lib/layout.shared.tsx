import type { BaseLayoutProps } from "fumadocs-ui/layouts/shared";

import { DocsNavTitle } from "@/components/neon-labs/docs-nav-title";

import { githubUrl } from "./shared";

export const baseOptions = (): BaseLayoutProps => ({
  githubUrl,
  links: [
    { text: "Extensions", url: "/extensions" },
    { text: "REPL", url: "/repl" },
    { text: "Benchmarks", url: "/docs/benchmarks" },
  ],
  nav: {
    // The shared Neon OSS lockup, with the menu of Neon's other projects.
    title: DocsNavTitle,
  },
});
