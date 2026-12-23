import { ArrowUpRightIcon } from "@phosphor-icons/react/dist/ssr";
import { highlight } from "fumadocs-core/highlight";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";

import { CopyCommandButton } from "@/components/landing/copy-command-button";
import {
  extensionDescription,
  extensionHomepage,
  extensionPackage,
  extensionSlug,
  extensionUsage,
  formatSize,
} from "@/lib/extensions";
import type { Extension } from "@/lib/extensions";

const externalProps = { rel: "noopener noreferrer", target: "_blank" } as const;

const linkClass =
  "text-muted-foreground hover:text-foreground inline-flex items-center gap-1 underline-offset-4 transition-colors hover:underline";

/** The links under an extension: its repo, its docs, its homepage, and npm. */
const links = (extension: Extension) =>
  [
    extension.repo && {
      href: extension.repo,
      label: extension.repo.startsWith("https://github.com/")
        ? "GitHub"
        : "Repo",
    },
    extension.docs && { href: extension.docs, label: "Documentation" },
    extension.homepage && { href: extension.homepage, label: "Homepage" },
    extension.npmjsUrl && { href: extension.npmjsUrl, label: "npm" },
  ].filter((link): link is { href: string; label: string } => Boolean(link));

/** One extension: what it is, how to install and load it, and where to read more. */
export const ExtensionCard = async ({
  extension,
}: {
  extension: Extension;
}) => {
  const slug = extensionSlug(extension);
  const npmPackage = extensionPackage(extension);
  const usage = extensionUsage(extension);
  const homepage = extensionHomepage(extension);
  const code = usage
    ? await highlight(usage, {
        lang: "ts",
        themes: { dark: "github-dark", light: "github-light" },
      })
    : null;

  return (
    <article
      aria-labelledby={`${slug}-title`}
      className="grid scroll-mt-24 grid-cols-[minmax(0,1fr)] gap-6 py-10 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] lg:gap-12"
      id={slug}
    >
      <div className="flex min-w-0 flex-col gap-4">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <h2
            className="text-foreground font-mono text-xl"
            id={`${slug}-title`}
          >
            {homepage ? (
              <a
                className="hover:text-brand-ink transition-colors"
                href={homepage}
                {...externalProps}
              >
                {extension.name}
              </a>
            ) : (
              extension.name
            )}
          </h2>
          <a
            aria-label={`Link to ${extension.name}`}
            className="text-faint hover:text-foreground font-mono text-sm"
            href={`#${slug}`}
          >
            #
          </a>
          {extension.featured ? (
            <span className="bg-primary text-primary-foreground text-eyebrow px-1.5 py-px font-mono uppercase">
              Featured
            </span>
          ) : null}
        </div>
        <div className="text-muted-foreground prose-sm [&_a]:text-foreground [&_strong]:text-foreground flex flex-col gap-3 text-sm [&_a]:underline [&_a]:underline-offset-4 [&_code]:font-mono [&_li]:ml-4 [&_li]:list-disc [&_p]:leading-relaxed [&_ul]:mt-2">
          <Markdown remarkPlugins={[remarkGfm]}>
            {extensionDescription(extension)}
          </Markdown>
        </div>
        <ul className="flex flex-wrap gap-2">
          {(extension.tags ?? []).map((tag) => (
            <li
              className="border-border text-muted-foreground border px-2 py-0.5 font-mono text-xs"
              key={tag}
            >
              {tag}
            </li>
          ))}
        </ul>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
          {links(extension).map((link) => (
            <a
              className={linkClass}
              href={link.href}
              key={link.label}
              {...externalProps}
            >
              {link.label}
              <ArrowUpRightIcon aria-hidden="true" className="size-3" />
            </a>
          ))}
          {extension.size ? (
            <span className="text-faint ml-auto font-mono text-xs">
              {formatSize(extension.size)} gzipped
            </span>
          ) : null}
        </div>
      </div>
      <div className="flex min-w-0 flex-col gap-3">
        {npmPackage ? (
          <CopyCommandButton
            className="self-start"
            command={`npm install ${npmPackage}`}
          />
        ) : (
          <p className="text-muted-foreground font-mono text-xs">
            Included in{" "}
            <span className="text-foreground">@electric-sql/pglite</span>
          </p>
        )}
        {code ? (
          <div className="bg-card border-border landing-code text-nav overflow-x-auto border p-4 font-mono leading-relaxed">
            {code}
          </div>
        ) : null}
      </div>
    </article>
  );
};
