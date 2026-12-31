import { render, toText } from "@copybook/core";
import { ArrowUpRightIcon } from "@phosphor-icons/react/dist/ssr";

import { CopyPromptButton } from "@/components/landing/copy-prompt-button";
import { Container, LinkButton } from "@/components/landing/primitives";
import { NeonMark } from "@/components/neon-labs/marks";
import { neonUtm } from "@/lib/neon-utm";
import { moveToNeonPrompt } from "@/lib/prompts";
import { neonUrl } from "@/lib/shared";

const STEPS = [
  {
    body: "Give every test, preview, and browser tab its own Postgres. No containers, no shared dev database, nothing to clean up.",
    title: "Build and test on PGlite",
  },
  {
    body: "It's the same Postgres: your schema, your SQL, your extensions. Dump a PGlite database with pg_dump when you're ready to move it.",
    title: "Keep the same Postgres",
  },
  {
    body: "Ship to Neon's serverless Postgres, with branches for every preview, autoscaling, and scale to zero.",
    title: "Run it on Neon",
  },
] as const;

/**
 * The one section in Neon's colors: PGlite for local work, Neon in
 * production. PGlite yellow stays out of it.
 */
export const NeonSection = () => (
  <section aria-labelledby="neon-title" className="pb-section">
    <Container>
      <div className="border-border bg-card relative overflow-hidden border">
        <div
          aria-hidden="true"
          className="neon-horizon absolute inset-x-0 top-0"
        />
        <div className="grid gap-12 p-8 md:p-12 lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)] lg:gap-16">
          <div className="flex flex-col items-start">
            <p className="eyebrow flex items-center gap-2">
              <NeonMark className="text-neon-logo size-3.5" />
              PGlite and Neon
            </p>
            <h2
              className="text-section tracking-display text-foreground mt-4 font-medium text-balance"
              id="neon-title"
            >
              Postgres on your laptop.{" "}
              <span className="text-neon">Postgres in production.</span>
            </h2>
            <p className="text-body text-muted-foreground mt-4 text-pretty">
              PGlite is part of Neon OSS. Prototype and test against a real
              Postgres that runs anywhere, then deploy the same database to
              Neon.
            </p>
            <div className="mt-8 flex flex-wrap gap-2">
              <LinkButton
                external
                href={neonUtm(neonUrl, "homepage")}
                variant="outline"
              >
                Start on Neon
                <ArrowUpRightIcon aria-hidden="true" />
              </LinkButton>
              <CopyPromptButton
                label="Copy the move-to-Neon prompt"
                prompt={toText(render(moveToNeonPrompt))}
                variant="ghost"
              />
            </div>
          </div>
          <ol className="border-border flex flex-col border-l">
            {STEPS.map((step, index) => (
              <li className="relative pb-8 pl-8 last:pb-0" key={step.title}>
                <span
                  aria-hidden="true"
                  className="bg-card border-neon text-neon text-eyebrow absolute top-0 -left-3 flex size-6 items-center justify-center border font-mono"
                >
                  {index + 1}
                </span>
                <h3 className="text-foreground text-lg font-medium">
                  {step.title}
                </h3>
                <p className="text-muted-foreground mt-2 text-sm leading-relaxed">
                  {step.body}
                </p>
              </li>
            ))}
          </ol>
        </div>
      </div>
    </Container>
  </section>
);
