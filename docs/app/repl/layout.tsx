import type { ReactNode } from "react";

import { SiteNav } from "@/components/landing/site-nav";

/** The playground fills the window under the nav, with no footer. */
const ReplLayout = ({ children }: Readonly<{ children: ReactNode }>) => (
  <div className="flex h-dvh flex-col overflow-hidden">
    <SiteNav />
    <main className="flex min-h-0 flex-1 pt-14" id="main">
      {children}
    </main>
  </div>
);

export default ReplLayout;
