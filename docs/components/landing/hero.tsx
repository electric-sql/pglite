import { render, toText } from "@copybook/core";
import {
  ArrowRightIcon,
  TerminalWindowIcon,
} from "@phosphor-icons/react/dist/ssr";

import { CopyCommandButton } from "@/components/landing/copy-command-button";
import { CopyPromptButton } from "@/components/landing/copy-prompt-button";
import { ElephantChain } from "@/components/landing/elephant-chain";
import { HeroTerminal } from "@/components/landing/hero-terminal";
import {
  Container,
  LinkButton,
  MetaStrip,
} from "@/components/landing/primitives";
import { getStargazersCount } from "@/lib/github";
import { HOME } from "@/lib/home";
import { formatCompact, getWeeklyDownloads } from "@/lib/npm";
import { pglite } from "@/lib/pglite";
import { setupPrompt } from "@/lib/prompts";
import { installCommand } from "@/lib/shared";

const metaItems = async () => {
  const [stars, downloads] = await Promise.all([
    getStargazersCount(),
    getWeeklyDownloads(),
  ]);
  return [
    `Postgres ${pglite.postgresMajor}`,
    `${pglite.gzippedMb}MB gzipped`,
    stars === null ? null : `${formatCompact(stars)} stars`,
    downloads === null ? null : `${formatCompact(downloads)} downloads a week`,
  ].filter((item) => item !== null);
};

/**
 * A split hero: the pitch on the left, and on the right a real Postgres
 * session in a terminal, with the elephant chain standing behind it.
 */
export const Hero = async () => {
  const meta = await metaItems();

  return (
    <section
      aria-labelledby="top-title"
      className="relative isolate overflow-hidden pt-28 pb-20 md:pt-36 md:pb-28"
      id="top"
    >
      <div aria-hidden="true" className="hero-grid absolute inset-0 -z-10" />
      <div
        aria-hidden="true"
        className="brand-horizon absolute inset-x-0 bottom-0"
      />

      <Container className="grid grid-cols-[minmax(0,1fr)] items-center gap-14 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)] lg:gap-10">
        <div className="flex flex-col items-start">
          <p className="hero-enter hero-delay-100 eyebrow flex items-center gap-2">
            <span aria-hidden="true" className="bg-brand-ink size-1.5" />A Neon
            OSS project
          </p>
          <h1
            className="hero-enter hero-delay-200 text-display tracking-display text-foreground mt-5 font-medium text-balance"
            id="top-title"
          >
            Postgres,
            <span className="block">
              embedded <span className="text-brand-ink">anywhere.</span>
            </span>
          </h1>
          <p className="hero-enter hero-delay-300 text-body-lg text-muted-foreground mt-6 max-w-xl text-pretty">
            {HOME.description}
          </p>
          <div className="hero-enter hero-delay-400 mt-8 flex max-w-full flex-wrap gap-2">
            <LinkButton href="/docs" size="lg">
              Get started
              <ArrowRightIcon aria-hidden="true" />
            </LinkButton>
            <CopyCommandButton command={installCommand} />
          </div>
          <div className="hero-enter hero-delay-500 mt-3 -ml-3.5 flex flex-wrap gap-1">
            <CopyPromptButton
              prompt={toText(render(setupPrompt))}
              variant="ghost"
            />
            <LinkButton href="/repl" variant="ghost">
              <TerminalWindowIcon aria-hidden="true" />
              Open the REPL
            </LinkButton>
          </div>
          <MetaStrip className="hero-enter hero-delay-600 mt-6" items={meta} />
        </div>

        <div className="relative">
          <ElephantChain className="pointer-events-none absolute -top-20 -right-4 hidden w-[52%] opacity-90 lg:block" />
          <div className="hero-enter-window hero-delay-500 relative lg:mt-32 lg:mr-8">
            <HeroTerminal />
          </div>
        </div>
      </Container>
    </section>
  );
};
