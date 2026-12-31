import type { Metadata } from "next";

import { LinkButton } from "@/components/landing/primitives";
import { SiteFooter } from "@/components/landing/site-footer";
import { SiteNav } from "@/components/landing/site-nav";

// Next.js marks this page noindex and answers with a 404.
export const metadata: Metadata = { title: "Page not found" };

const NotFound = () => (
  <div className="flex flex-1 flex-col">
    <SiteNav />
    <main
      className="flex flex-1 flex-col items-center justify-center px-6 pt-36 pb-24 text-center"
      id="main"
    >
      <p className="text-brand-ink font-mono text-sm">404</p>
      <h1 className="mt-3 text-3xl font-medium">Page not found</h1>
      <p className="text-muted-foreground mt-3 max-w-md text-balance">
        This page doesn&apos;t exist, or it moved. The docs have everything
        else, and search finds the rest.
      </p>
      <div className="mt-8 flex flex-wrap justify-center gap-2">
        <LinkButton href="/docs">Read the docs</LinkButton>
        <LinkButton href="/" variant="outline">
          Go to the home page
        </LinkButton>
      </div>
    </main>
    <SiteFooter />
  </div>
);

export default NotFound;
