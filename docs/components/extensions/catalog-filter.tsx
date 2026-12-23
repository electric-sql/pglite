"use client";

import { MagnifyingGlassIcon } from "@phosphor-icons/react";
import { useMemo, useState } from "react";
import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

export interface CatalogEntry {
  name: string;
  node: ReactNode;
  search: string;
  slug: string;
  tags: string[];
}

/** The catalog with a search box and tag filters, all in the browser. */
export const CatalogFilter = ({
  entries,
  tags,
}: {
  entries: CatalogEntry[];
  tags: { count: number; name: string }[];
}) => {
  const [tag, setTag] = useState<string | null>(null);
  const [query, setQuery] = useState("");

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return entries.filter(
      (entry) =>
        (!tag || entry.tags.includes(tag)) &&
        (!needle || entry.search.includes(needle))
    );
  }, [entries, query, tag]);

  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
        <fieldset className="flex flex-wrap gap-2">
          <legend className="sr-only">Filter by tag</legend>
          {tags.map((option) => {
            const selected = option.name === tag;
            return (
              <button
                aria-pressed={selected}
                className={cn(
                  "border-border text-muted-foreground hover:text-foreground focus-visible:ring-ring/50 inline-flex h-8 items-center gap-2 border px-3 font-mono text-xs transition-colors outline-none focus-visible:ring-2",
                  selected &&
                    "bg-primary text-primary-foreground border-primary hover:text-primary-foreground"
                )}
                key={option.name}
                onClick={() => setTag(selected ? null : option.name)}
                type="button"
              >
                {option.name}
                <span className={cn(selected ? "opacity-70" : "text-faint")}>
                  {option.count}
                </span>
              </button>
            );
          })}
        </fieldset>
        <label className="border-border focus-within:ring-ring/50 flex h-9 items-center gap-2 border px-3 focus-within:ring-2 md:w-72">
          <MagnifyingGlassIcon
            aria-hidden="true"
            className="text-muted-foreground size-4"
          />
          <span className="sr-only">Search extensions</span>
          <input
            className="placeholder:text-faint min-w-0 flex-1 bg-transparent text-sm outline-none"
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search extensions"
            type="search"
            value={query}
          />
        </label>
      </div>
      <p aria-live="polite" className="text-muted-foreground font-mono text-xs">
        {visible.length === entries.length
          ? `${entries.length} extensions`
          : `${visible.length} of ${entries.length} extensions`}
      </p>
      <ul className="border-border flex flex-col border-t">
        {visible.map((entry) => (
          <li className="border-border border-b" key={entry.slug}>
            {entry.node}
          </li>
        ))}
      </ul>
      {visible.length === 0 ? (
        <p className="text-muted-foreground text-sm">
          No extension matches. Try another word, or clear the tag.
        </p>
      ) : null}
    </div>
  );
};
