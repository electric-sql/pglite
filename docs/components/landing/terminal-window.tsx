import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

/** A square window with a title bar, for the hero terminal. */
export const TerminalWindow = ({
  children,
  className,
  status,
  title,
}: {
  children: ReactNode;
  className?: string;
  status?: ReactNode;
  title: string;
}) => (
  <div
    className={cn(
      "bg-card/90 shadow-window flex flex-col overflow-hidden backdrop-blur-md",
      className
    )}
  >
    <div className="border-border flex h-10 shrink-0 items-center justify-between gap-4 border-b px-4">
      <div className="flex items-center gap-1.5" aria-hidden="true">
        <span className="bg-border size-2.5" />
        <span className="bg-border size-2.5" />
        <span className="bg-border size-2.5" />
      </div>
      <p className="text-muted-foreground truncate font-mono text-xs">
        {title}
      </p>
      <div className="flex min-w-14 justify-end">{status}</div>
    </div>
    {children}
  </div>
);
