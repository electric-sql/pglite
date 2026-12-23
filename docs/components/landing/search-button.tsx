"use client";

import { MagnifyingGlassIcon } from "@phosphor-icons/react";
import { useSearchContext } from "fumadocs-ui/contexts/search";

import { linkButtonVariants } from "@/components/landing/primitives";

/** Opens the docs search, the same dialog as ⌘K. */
export const SearchButton = () => {
  const { setOpenSearch } = useSearchContext();

  return (
    <button
      aria-label="Search the docs"
      className={linkButtonVariants({ variant: "ghost" })}
      onClick={() => setOpenSearch(true)}
      type="button"
    >
      <MagnifyingGlassIcon aria-hidden="true" />
      <kbd className="text-faint hidden font-mono text-xs lg:inline">⌘K</kbd>
    </button>
  );
};
