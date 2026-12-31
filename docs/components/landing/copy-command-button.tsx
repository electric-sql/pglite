"use client";

import { CheckIcon, CopyIcon } from "@phosphor-icons/react";
import { useEffect, useState } from "react";

import { linkButtonVariants } from "@/components/landing/primitives";
import { cn } from "@/lib/utils";

const RESET_AFTER_MS = 2000;

/** Shows a shell command and copies it. */
export const CopyCommandButton = ({
  className,
  command,
}: {
  className?: string;
  command: string;
}) => {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) {
      return;
    }
    const timeout = setTimeout(() => setCopied(false), RESET_AFTER_MS);
    return () => clearTimeout(timeout);
  }, [copied]);

  const copy = async () => {
    await navigator.clipboard.writeText(command);
    setCopied(true);
  };

  return (
    <button
      aria-label={copied ? "Copied" : `Copy “${command}”`}
      className={cn(
        linkButtonVariants({ size: "lg", variant: "outline" }),
        "text-nav max-w-full font-mono font-normal",
        className
      )}
      onClick={copy}
      type="button"
    >
      <span aria-hidden="true" className="text-faint">
        $
      </span>
      <span className="min-w-0 truncate" title={command}>
        {command}
      </span>
      <span aria-live="polite" className="text-muted-foreground">
        {copied ? (
          <CheckIcon aria-hidden="true" />
        ) : (
          <CopyIcon aria-hidden="true" />
        )}
      </span>
    </button>
  );
};
