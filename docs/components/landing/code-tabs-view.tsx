"use client";

import type { ReactNode } from "react";

import { CopyCommandButton } from "@/components/landing/copy-command-button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { installCommand } from "@/lib/shared";

export interface HighlightedSample {
  code: string;
  html: ReactNode;
  id: string;
  label: string;
}

/** The code samples in tabs, in a window like the hero terminal. */
export const CodeTabsView = ({ samples }: { samples: HighlightedSample[] }) => (
  <div className="flex min-w-0 flex-col gap-3">
    <div className="bg-card shadow-window min-w-0">
      <Tabs defaultValue={samples[0]?.id}>
        <TabsList variant="code">
          {samples.map((sample) => (
            <TabsTrigger key={sample.id} value={sample.id}>
              {sample.label}
            </TabsTrigger>
          ))}
        </TabsList>
        {samples.map((sample) => (
          <TabsContent key={sample.id} value={sample.id}>
            <div className="landing-code text-nav overflow-x-auto p-5 font-mono leading-relaxed">
              {sample.html}
            </div>
          </TabsContent>
        ))}
      </Tabs>
    </div>
    <CopyCommandButton className="self-start" command={installCommand} />
  </div>
);
