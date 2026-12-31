import { isMarkdownPreferred, rewritePath } from "fumadocs-core/negotiation";
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

import { AGENT_PATHS } from "./lib/agent";
import { MOVED_PAGES } from "./lib/moved-pages";
import { docsContentRoute, docsRoute } from "./lib/shared";

const MOVED_SOURCES = new Set<string>(MOVED_PAGES.map((page) => page.source));

const { rewrite: rewriteDocs } = rewritePath(
  `${docsRoute}{/*path}`,
  `${docsContentRoute}{/*path}/content.md`
);

/** Pages that aren't docs but have a Markdown copy. */
const MARKDOWN_COPIES: Record<string, string> = {
  "/": AGENT_PATHS.homeMarkdown,
  "/extensions": AGENT_PATHS.extensionsMarkdown,
};

/**
 * Serves the landing page, the extension catalog, and the docs as Markdown
 * to agents that ask for it with `Accept: text/markdown`.
 */
export const proxy = (request: NextRequest) => {
  const { pathname } = request.nextUrl;

  // `next.config` rewrites explicit `.md` URLs, which have one representation.
  if (pathname.endsWith(".md")) {
    return NextResponse.next();
  }

  // Moved pages and old `.html` URLs are redirects, whatever the `Accept`.
  // Netlify runs this proxy before `next.config` redirects, so rewriting
  // them here would skip the redirect and ask for a page that isn't there.
  if (pathname.endsWith(".html") || MOVED_SOURCES.has(pathname)) {
    return NextResponse.next();
  }

  if (isMarkdownPreferred(request)) {
    const negotiated = MARKDOWN_COPIES[pathname] ?? rewriteDocs(pathname);
    if (negotiated) {
      return NextResponse.rewrite(new URL(negotiated, request.nextUrl), {
        // This URL has two representations, selected by `Accept`.
        headers: { Vary: "Accept" },
      });
    }
  }

  // HTML responses share the URL with Markdown negotiation.
  return NextResponse.next({ headers: { Vary: "Accept" } });
};

export const config = {
  matcher: ["/", "/extensions", "/docs", "/docs/:path*"],
};
