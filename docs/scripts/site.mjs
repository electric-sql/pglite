// Where check-links and check-agents find the site under test, and which URLs
// are its own. A build for a Netlify preview links to the preview's URL, a
// production build to pglite.dev, and either may run on localhost.

/** The running site the checks fetch from, such as http://localhost:3100. */
export const base = (process.argv[2] ?? "http://localhost:3000").replace(
  /\/$/u,
  ""
);

const PRODUCTION_URL = "https://pglite.dev";
const LOC = /<loc>(?<loc>[^<]+)<\/loc>/u;

/**
 * The URL the site was built for: NEXT_PUBLIC_SITE_URL when it's set, or
 * else the origin the site's own sitemap lists, or else pglite.dev.
 */
export const builtSiteUrl = async () => {
  if (process.env.NEXT_PUBLIC_SITE_URL) {
    return process.env.NEXT_PUBLIC_SITE_URL.replace(/\/$/u, "");
  }
  const sitemap = await fetch(`${base}/sitemap.xml`)
    .then((response) => (response.ok ? response.text() : ""))
    .catch(() => "");
  const loc = LOC.exec(sitemap)?.groups?.loc;
  return loc ? new URL(loc).origin : PRODUCTION_URL;
};

/**
 * Returns a function that gives the path (with its query) of a URL on this
 * site, resolved against the page it's on, or undefined for another site's
 * URL. The running site, the URL it was built for, and pglite.dev all count
 * as this site.
 */
export const ownPath = (siteUrl) => {
  const own = new Set([
    new URL(base).origin,
    new URL(siteUrl).origin,
    PRODUCTION_URL,
  ]);
  return (href, from = "/") => {
    let url;
    try {
      url = new URL(href, `${base}${from}`);
    } catch {
      return;
    }
    return own.has(url.origin) ? `${url.pathname}${url.search}` : undefined;
  };
};
