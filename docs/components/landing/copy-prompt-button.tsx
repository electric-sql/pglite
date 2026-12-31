"use client";

import { CheckIcon, RobotIcon } from "@phosphor-icons/react";
import type { VariantProps } from "class-variance-authority";
import { useEffect, useState } from "react";

import { linkButtonVariants } from "@/components/landing/primitives";

const RESET_AFTER_MS = 2000;

/** Copies a prompt for a coding agent, as Copybook's hero button does. */
export const CopyPromptButton = ({
  label = "Copy prompt for your agent",
  prompt,
  variant = "outline",
}: {
  label?: string;
  prompt: string;
  variant?: VariantProps<typeof linkButtonVariants>["variant"];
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
    await navigator.clipboard.writeText(prompt);
    setCopied(true);
  };

  return (
    <button
      className={linkButtonVariants({ variant })}
      onClick={copy}
      title={prompt}
      type="button"
    >
      {copied ? (
        <CheckIcon aria-hidden="true" />
      ) : (
        <RobotIcon aria-hidden="true" />
      )}
      <span aria-live="polite">{copied ? "Copied" : label}</span>
    </button>
  );
};
