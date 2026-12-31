import {
  BroadcastIcon,
  CubeIcon,
  DatabaseIcon,
  FeatherIcon,
  GlobeHemisphereWestIcon,
  PuzzlePieceIcon,
} from "@phosphor-icons/react/dist/ssr";
import Link from "next/link";
import type { ComponentType } from "react";

import { Container } from "@/components/landing/primitives";
import { SectionHeading } from "@/components/landing/section-heading";
import { FEATURES } from "@/lib/home";
import type { FeatureId } from "@/lib/home";

const ICONS: Record<
  FeatureId,
  ComponentType<{ className?: string; "aria-hidden"?: boolean }>
> = {
  everywhere: GlobeHemisphereWestIcon,
  extendable: PuzzlePieceIcon,
  lightweight: FeatherIcon,
  persistent: CubeIcon,
  reactive: BroadcastIcon,
  real: DatabaseIcon,
};

/** Six things PGlite does, each linking to its docs. */
export const Features = () => (
  <section aria-labelledby="features-title" className="py-section">
    <Container>
      <SectionHeading
        eyebrow="Why PGlite"
        id="features-title"
        title="A whole Postgres, wherever your code is."
      >
        One import gives your app, your tests, or your agent its own database,
        with nothing to install and nothing to connect to.
      </SectionHeading>
      <ul className="border-border mt-14 grid border-t border-l sm:grid-cols-2 lg:grid-cols-3">
        {FEATURES.map((feature) => {
          const Icon = ICONS[feature.id];
          return (
            <li className="border-border border-r border-b" key={feature.title}>
              <Link
                className="group hover:bg-card focus-visible:bg-card flex h-full flex-col gap-3 p-7 transition-colors outline-none"
                href={feature.href}
              >
                <Icon aria-hidden className="text-brand-ink size-6" />
                <h3 className="text-foreground mt-2 text-lg font-medium">
                  {feature.title}
                </h3>
                <p className="text-muted-foreground text-sm leading-relaxed">
                  {feature.body}
                </p>
              </Link>
            </li>
          );
        })}
      </ul>
    </Container>
  </section>
);
