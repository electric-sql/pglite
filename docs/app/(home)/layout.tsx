import type { ReactNode } from "react";

import { JsonLd } from "@/components/json-ld";
import { SiteFooter } from "@/components/landing/site-footer";
import { SiteNav } from "@/components/landing/site-nav";
import { homeJsonLd } from "@/lib/seo";

const HomeLayout = ({ children }: Readonly<{ children: ReactNode }>) => (
  <div className="flex flex-1 flex-col">
    <JsonLd data={homeJsonLd()} />
    <a
      className="bg-primary text-primary-foreground fixed top-3 left-3 z-50 -translate-y-20 px-3 py-2 text-sm font-medium focus-visible:translate-y-0"
      href="#main"
    >
      Skip to content
    </a>
    <SiteNav />
    <main className="flex-1" id="main">
      {children}
    </main>
    <SiteFooter />
  </div>
);

export default HomeLayout;
