"use client";

import type { ComponentProps } from "react";

import { NeonLabsLockup } from "@/components/neon-labs/labs-lockup";

/**
 * The docs sidebar and mobile header title. Fumadocs calls a component title
 * with the props it would give its home link; the lockup takes the href and
 * class, and draws its own links.
 */
export const DocsNavTitle = ({ className, href }: ComponentProps<"a">) => (
  <NeonLabsLockup className={className} current="pglite" homeHref={href} />
);
