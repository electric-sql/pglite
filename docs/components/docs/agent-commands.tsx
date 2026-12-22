import { render, toText } from "@copybook/core";

import { CopyCommandButton } from "@/components/landing/copy-command-button";
import { CopyPromptButton } from "@/components/landing/copy-prompt-button";
import {
  addDocsMcp,
  installSkill,
  moveToNeonPrompt,
  setupPrompt,
} from "@/lib/prompts";

/** Copybook-defined text for the AI agents page, by name, so MDX stays short. */
export const AGENT_TEXT = {
  addDocsMcp: () => toText(render(addDocsMcp)),
  installSkill: () => toText(render(installSkill)),
  moveToNeonPrompt: () => toText(render(moveToNeonPrompt)),
  setupPrompt: () => toText(render(setupPrompt)),
} as const;

const PromptBox = ({ prompt }: { prompt: string }) => (
  <div className="not-prose border-border bg-card my-4 flex flex-col gap-3 border p-4">
    <p className="text-foreground font-mono text-sm leading-relaxed">
      {prompt}
    </p>
    <div>
      <CopyPromptButton label="Copy prompt" prompt={prompt} />
    </div>
  </div>
);

const CommandBox = ({ command }: { command: string }) => (
  <div className="not-prose my-4">
    <CopyCommandButton command={command} />
  </div>
);

export const SetupPrompt = () => (
  <PromptBox prompt={AGENT_TEXT.setupPrompt()} />
);
export const MoveToNeonPrompt = () => (
  <PromptBox prompt={AGENT_TEXT.moveToNeonPrompt()} />
);
export const SkillInstall = () => (
  <CommandBox command={AGENT_TEXT.installSkill()} />
);
export const DocsMcpCommand = () => (
  <CommandBox command={AGENT_TEXT.addDocsMcp()} />
);
