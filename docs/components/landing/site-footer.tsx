import Link from "next/link";

import { Container, Logo, MetaStrip } from "@/components/landing/primitives";
import { neonUtm } from "@/lib/neon-utm";
import { pglite } from "@/lib/pglite";
import {
  discordUrl,
  electricUrl,
  githubUrl,
  neonUrl,
  npmUrl,
} from "@/lib/shared";

const LINKS = [
  { href: "/docs", label: "Docs" },
  { href: "/extensions", label: "Extensions" },
  { href: "/repl", label: "REPL" },
  { href: "/docs/benchmarks", label: "Benchmarks" },
  { href: "/docs/examples", label: "Examples" },
  { external: true, href: githubUrl, label: "GitHub" },
  { external: true, href: npmUrl, label: "npm" },
  { external: true, href: discordUrl, label: "Discord" },
] as const;

const externalProps = { rel: "noopener noreferrer", target: "_blank" } as const;

const metaLink =
  "hover:text-foreground underline-offset-4 transition-colors hover:underline";

export const SiteFooter = () => (
  <footer className="border-divider border-t py-16">
    <Container className="flex flex-col items-center gap-8 text-center">
      <Logo />
      <ul className="text-nav flex flex-wrap justify-center gap-x-6 gap-y-2 font-medium">
        {LINKS.map((link) => (
          <li key={link.href}>
            <Link
              className="text-muted-foreground hover:text-foreground transition-colors"
              href={link.href}
              {...("external" in link ? externalProps : {})}
            >
              {link.label}
            </Link>
          </li>
        ))}
      </ul>
      <MetaStrip
        className="flex flex-wrap justify-center gap-y-1"
        items={[
          <a
            className={metaLink}
            href={`${githubUrl}/blob/main/LICENSE`}
            key="apache"
            {...externalProps}
          >
            Apache 2.0
          </a>,
          <a
            className={metaLink}
            href={`${githubUrl}/blob/main/POSTGRES-LICENSE`}
            key="postgres"
            {...externalProps}
          >
            PostgreSQL License
          </a>,
          <a
            className={metaLink}
            href={`${npmUrl}/v/${pglite.version}`}
            key="version"
            {...externalProps}
          >
            v{pglite.version}
          </a>,
          <Link
            className={metaLink}
            href="/llms.txt"
            key="llms"
            prefetch={false}
          >
            llms.txt
          </Link>,
        ]}
      />
      <p className="text-muted-foreground text-sm">
        Made by{" "}
        <a
          className="text-foreground underline underline-offset-4"
          href={neonUtm(neonUrl, "homepage")}
          {...externalProps}
        >
          Neon
        </a>
        . Originally created by{" "}
        <a
          className="text-foreground underline underline-offset-4"
          href={electricUrl}
          {...externalProps}
        >
          Electric
        </a>
        .
      </p>
    </Container>
  </footer>
);
