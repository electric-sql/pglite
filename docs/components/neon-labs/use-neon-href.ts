"use client";

import { usePathname } from "next/navigation";

import { neonUtm, neonUtmMediumForPath } from "@/lib/neon-utm";

/**
 * A neon.com link tagged for the page it's on. Each site that uses this
 * folder provides its own `@/lib/neon-utm`.
 */
export const useNeonHref = (href: string) =>
  neonUtm(href, neonUtmMediumForPath(usePathname()));
