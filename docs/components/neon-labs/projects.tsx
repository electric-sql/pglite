/*
 * Neon OSS: the projects that share the Neon lockup and project menu.
 *
 * To add a project, add an entry below with a mark in `marks.tsx`. This
 * folder only imports `@/lib/utils`, `@/lib/neon-utm` (each site's UTM tags
 * for neon.com links), Base UI, Phosphor icons, and the Copybook mark, so it
 * can move to a shared registry once another project adopts it.
 */
import type { ReactNode } from "react";

import { CopybookMark } from "@/components/copybook-mark";
import { PGliteMark } from "@/components/neon-labs/marks";

export const NEON_LABS = {
  name: "Neon OSS",
  neonLabel: "neon.com",
  neonUrl: "https://neon.com",
} as const;

export interface LabsProject {
  description: string;
  /** Where the project lives, used when it isn't the current site. */
  href: string;
  id: string;
  /** The project's mark, drawn at the size `className` sets. */
  mark: (className: string) => ReactNode;
  name: string;
}

export const NEON_LABS_PROJECTS = [
  {
    description: "Tested snippets and agent prompts",
    href: "https://copybook.dev",
    id: "copybook",
    mark: (className) => <CopybookMark className={className} />,
    name: "Copybook",
  },
  {
    description: "Embeddable Postgres in WASM",
    href: "https://pglite.dev",
    id: "pglite",
    mark: (className) => <PGliteMark className={className} />,
    name: "PGlite",
  },
] as const satisfies readonly LabsProject[];

export type LabsProjectId = (typeof NEON_LABS_PROJECTS)[number]["id"];
