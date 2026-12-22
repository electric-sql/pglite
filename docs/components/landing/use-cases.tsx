import {
  BrowsersIcon,
  FlaskIcon,
  RobotIcon,
  ArrowsClockwiseIcon,
} from "@phosphor-icons/react/dist/ssr";
import Link from "next/link";
import type { ComponentType } from "react";

import { Container } from "@/components/landing/primitives";
import { SectionHeading } from "@/components/landing/section-heading";
import { USE_CASES } from "@/lib/home";
import type { UseCaseId } from "@/lib/home";

const ICONS: Record<
  UseCaseId,
  ComponentType<{ className?: string; "aria-hidden"?: boolean }>
> = {
  agents: RobotIcon,
  "local-first": ArrowsClockwiseIcon,
  playgrounds: BrowsersIcon,
  tests: FlaskIcon,
};

export const UseCases = () => (
  <section
    aria-labelledby="use-cases-title"
    className="py-section border-divider border-t"
  >
    <Container>
      <SectionHeading
        eyebrow="Use cases"
        id="use-cases-title"
        title="Postgres where it never fit before."
      />
      <ul className="mt-12 grid gap-6 sm:grid-cols-2 lg:grid-cols-4">
        {USE_CASES.map((useCase) => {
          const Icon = ICONS[useCase.id];
          return (
            <li key={useCase.title}>
              <Link
                className="group border-border hover:border-brand-ink focus-visible:border-brand-ink flex h-full flex-col border-t pt-6 transition-colors outline-none"
                href={useCase.href}
              >
                <Icon
                  aria-hidden
                  className="text-muted-foreground group-hover:text-brand-ink size-5 transition-colors"
                />
                <h3 className="text-foreground mt-4 font-medium">
                  {useCase.title}
                </h3>
                <p className="text-muted-foreground mt-2 text-sm leading-relaxed">
                  {useCase.body}
                </p>
              </Link>
            </li>
          );
        })}
      </ul>
    </Container>
  </section>
);
