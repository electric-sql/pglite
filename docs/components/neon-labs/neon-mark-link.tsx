"use client";

import { ContextMenu } from "@base-ui/react/context-menu";
import {
  ArrowUpRightIcon,
  BookOpenTextIcon,
  CheckIcon,
  CopyIcon,
} from "@phosphor-icons/react";
import { useEffect, useState } from "react";
import type { RefObject } from "react";

import {
  NEON_BRAND_URL,
  NeonLogo,
  neonLogoSvg,
} from "@/components/neon-labs/brand";
import { NeonMark } from "@/components/neon-labs/marks";
import { NEON_LABS } from "@/components/neon-labs/projects";
import { useNeonHref } from "@/components/neon-labs/use-neon-href";

/** How long "Copied" shows before the menu closes. */
const CONFIRM_MS = 1200;

type CopyStatus = "copied" | "failed" | "idle";

const COPY_LABELS: Record<CopyStatus, string> = {
  copied: "Copied",
  failed: "Couldn't copy",
  idle: "Copy logo as SVG",
};

const itemClass =
  "data-highlighted:bg-accent flex items-center gap-2.5 rounded-md px-2 py-1.5 text-sm outline-none";

/**
 * The Neon mark, linking to neon.com. Right-clicking it (or Shift+F10)
 * opens a menu to copy Neon's logo as SVG or open the brand guidelines.
 */
export const NeonMarkLink = ({
  container,
}: {
  /** Where the menu renders, so it takes the colors and fonts around it. */
  container: RefObject<HTMLElement | null>;
}) => {
  const [open, setOpen] = useState(false);
  const neonHref = useNeonHref(NEON_LABS.neonUrl);
  const brandHref = useNeonHref(NEON_BRAND_URL);
  const [status, setStatus] = useState<CopyStatus>("idle");

  useEffect(() => {
    if (status === "idle") {
      return;
    }
    const timeout = setTimeout(() => setOpen(false), CONFIRM_MS);
    return () => clearTimeout(timeout);
  }, [status]);

  const onOpenChange = (next: boolean) => {
    setOpen(next);
    if (!next) {
      setStatus("idle");
    }
  };

  const copyLogo = async () => {
    const theme = document.documentElement.classList.contains("dark")
      ? "dark"
      : "light";
    try {
      await navigator.clipboard.writeText(neonLogoSvg(theme));
      setStatus("copied");
    } catch {
      setStatus("failed");
    }
  };

  return (
    <ContextMenu.Root onOpenChange={onOpenChange} open={open}>
      <ContextMenu.Trigger
        render={
          <a
            aria-label="Neon"
            // Turns Neon's logo green on hover, and while its menu is open.
            className="text-foreground hover:text-neon-logo data-popup-open:text-neon-logo focus-visible:ring-ring/50 rounded-sm transition-colors outline-none focus-visible:ring-2"
            href={neonHref}
            rel="noopener noreferrer"
            target="_blank"
          >
            <NeonMark className="size-4.5" />
          </a>
        }
      />
      <ContextMenu.Portal container={container}>
        {/* Below the lockup, like the project menu, rather than at the pointer. */}
        <ContextMenu.Positioner
          align="start"
          anchor={container}
          className="isolate z-50"
          side="bottom"
          sideOffset={16}
        >
          <ContextMenu.Popup className="bg-popover text-popover-foreground border-border w-60 origin-(--transform-origin) rounded-lg border p-1.5 font-normal shadow-md transition-all duration-150 outline-none data-ending-style:scale-95 data-ending-style:opacity-0 data-starting-style:scale-95 data-starting-style:opacity-0">
            <ContextMenu.Item
              className="data-highlighted:bg-accent flex flex-col gap-2 rounded-md p-2 text-sm outline-none"
              closeOnClick={false}
              label="Copy logo as SVG"
              onClick={copyLogo}
            >
              <span className="bg-background border-border flex h-12 w-full items-center justify-center rounded-md border">
                <NeonLogo className="h-5 w-auto" />
              </span>
              <span className="flex items-center gap-2.5">
                {status === "copied" ? (
                  <CheckIcon aria-hidden="true" className="size-4" />
                ) : (
                  <CopyIcon aria-hidden="true" className="size-4" />
                )}
                <span aria-live="polite">{COPY_LABELS[status]}</span>
              </span>
            </ContextMenu.Item>
            <ContextMenu.Separator className="bg-border mx-1 my-1.5 h-px" />
            <ContextMenu.LinkItem
              className={itemClass}
              closeOnClick
              href={brandHref}
              rel="noopener noreferrer"
              target="_blank"
            >
              <BookOpenTextIcon aria-hidden="true" className="size-4" />
              <span className="flex-1">Brand guidelines</span>
              <ArrowUpRightIcon
                aria-hidden="true"
                className="text-muted-foreground size-3"
              />
            </ContextMenu.LinkItem>
          </ContextMenu.Popup>
        </ContextMenu.Positioner>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  );
};
