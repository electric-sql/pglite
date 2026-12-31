/*
 * UTM tags for links to neon.com, so Neon can count visits from this site.
 * utm_medium says which surface the link is on. Files the site serves as-is
 * (README.md, the skill, public/prompts, MDX) carry the tags in their text.
 */

export const NEON_UTM_SOURCE = "pglite";
export const NEON_UTM_CAMPAIGN = "pglite";

export type NeonUtmMedium =
  | "agents_md"
  | "docs_pglite_neon"
  | "homepage"
  | "llms_txt"
  | "readme"
  | "skill";

const NEON_HOST = /^(?:[a-z0-9-]+\.)*neon\.com$/u;

/**
 * Adds the tags to a neon.com URL, before any #anchor and after any existing
 * query. Leaves other hosts, and URLs that already have a utm_source, alone.
 */
export const neonUtm = (href: string, medium: NeonUtmMedium): string => {
  const url = new URL(href);
  if (!NEON_HOST.test(url.hostname) || url.searchParams.has("utm_source")) {
    return href;
  }
  url.searchParams.set("utm_source", NEON_UTM_SOURCE);
  url.searchParams.set("utm_medium", medium);
  url.searchParams.set("utm_campaign", NEON_UTM_CAMPAIGN);
  return url.toString();
};

/** The header is on every page: docs pages count as docs, the rest as the homepage. */
export const neonUtmMediumForPath = (pathname: string): NeonUtmMedium =>
  pathname === "/docs" || pathname.startsWith("/docs/")
    ? "docs_pglite_neon"
    : "homepage";

const TAGGED_MEDIUM = /(?<prefix>[?&]utm_source=pglite&utm_medium=)[a-z_]+/gu;

/** Re-tags already tagged links for another surface, such as llms-full.txt. */
export const retagNeonUtm = (text: string, medium: NeonUtmMedium): string =>
  text.replaceAll(TAGGED_MEDIUM, `$<prefix>${medium}`);
