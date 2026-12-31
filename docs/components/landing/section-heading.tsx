import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

/** An eyebrow, a title, and a line of copy, for each landing section. */
export const SectionHeading = ({
  align = "start",
  children,
  className,
  eyebrow,
  id,
  title,
}: {
  align?: "center" | "start";
  children?: ReactNode;
  className?: string;
  eyebrow: ReactNode;
  id: string;
  title: ReactNode;
}) => (
  <div
    className={cn(
      "flex max-w-2xl flex-col",
      align === "center" && "mx-auto items-center text-center",
      className
    )}
  >
    <p className="eyebrow">{eyebrow}</p>
    <h2
      className="text-section tracking-display text-foreground mt-4 font-medium text-balance"
      id={id}
    >
      {title}
    </h2>
    {children ? (
      <p className="text-body text-muted-foreground mt-4 text-pretty">
        {children}
      </p>
    ) : null}
  </div>
);
