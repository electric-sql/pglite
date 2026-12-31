import { GitHubLink } from "@/components/landing/github-link";
import { LinkButton } from "@/components/landing/primitives";
import { SearchButton } from "@/components/landing/search-button";
import { NeonLabsLockup } from "@/components/neon-labs/labs-lockup";

const LINKS = [
  { href: "/docs", label: "Docs" },
  { href: "/extensions", label: "Extensions", wide: true },
  { href: "/repl", label: "REPL", wide: true },
  { href: "/docs/benchmarks", label: "Benchmarks", wide: true },
] as const;

/** A full-width bar with a hairline under it, like the other Neon OSS sites. */
export const SiteNav = () => (
  <header className="bg-background/85 border-border fixed inset-x-0 top-0 z-40 border-b backdrop-blur-md">
    <nav
      aria-label="Main"
      className="flex h-14 items-center justify-between gap-6 px-5 md:px-8"
    >
      <NeonLabsLockup current="pglite" fullWidthMenu />
      <div className="flex items-center gap-1">
        {LINKS.map((link) => (
          <LinkButton
            className={"wide" in link ? "hidden md:inline-flex" : undefined}
            href={link.href}
            key={link.href}
            variant="ghost"
          >
            {link.label}
          </LinkButton>
        ))}
        <SearchButton />
        <GitHubLink />
      </div>
    </nav>
  </header>
);
