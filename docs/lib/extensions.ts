import { EXTENSIONS } from "@/lib/extensions-data";

export { EXTENSIONS as extensions } from "@/lib/extensions-data";

export const EXTENSION_TAGS = [
  "postgres extension",
  "pglite plugin",
  "postgres/contrib",
  "external",
] as const;

export type Tag = (typeof EXTENSION_TAGS)[number];

/** One entry in PGlite's extension catalog, as the pglite repo defines it. */
export interface Extension {
  core?: boolean;
  /** Markdown, indented like the source. Use `extensionDescription`. */
  description: string;
  descriptionHtml?: string;
  docs?: string;
  featured?: boolean;
  homepage?: string;
  importName?: string;
  importPath?: string;
  name: string;
  npmjsUrl?: string;
  npmPackage?: string;
  repo?: string;
  shortDescription?: string;
  /** Bytes, gzipped. */
  size?: number;
  tags?: Tag[];
}

const LEADING_SPACE = /^[ \t]*/u;

/** The description's Markdown with the source's indentation removed. */
export const extensionDescription = (extension: Extension) => {
  const lines = extension.description.replace(/^\n/u, "").trimEnd().split("\n");
  const indent = Math.min(
    ...lines
      .filter((line) => line.trim())
      .map((line) => line.match(LEADING_SPACE)?.[0].length ?? 0)
  );
  return lines
    .map((line) => line.slice(indent))
    .join("\n")
    .trim();
};

/** The npm package that ships an extension, or `null` when it's in PGlite. */
export const extensionPackage = (extension: Extension) =>
  extension.core
    ? null
    : (extension.npmPackage ??
      extension.importPath?.split("/").slice(0, 2).join("/") ??
      null);

export const featuredExtensions = EXTENSIONS.filter(
  (extension) => extension.featured
);

/**
 * An extension's anchor on the catalog page. This is the old site's slug,
 * kept exactly (it replaces only the first "/", " " and "_"), so links to
 * `/extensions#pg-uuidv7` and the like keep landing on the right entry.
 */
export const extensionSlug = (extension: Extension) =>
  extension.name
    .replace("/", "")
    .replace(" ", "-")
    .replace("_", "-")
    .toLowerCase();

/** The link an extension's name goes to. */
export const extensionHomepage = (extension: Extension) =>
  extension.homepage ?? extension.repo ?? extension.docs;

const SIZE_UNITS = ["B", "KB", "MB", "GB"] as const;
const BYTES_PER_KB = 1024;

export const formatSize = (bytes: number) => {
  let value = bytes;
  let unit = 0;
  while (value >= BYTES_PER_KB && unit < SIZE_UNITS.length - 1) {
    value /= BYTES_PER_KB;
    unit += 1;
  }
  return `${value.toFixed(1)} ${SIZE_UNITS[unit]}`;
};

/** How to load an extension: the import, and CREATE EXTENSION for Postgres ones. */
export const extensionUsage = (extension: Extension) => {
  if (!(extension.importName && extension.importPath)) {
    return null;
  }
  const lines = [
    `import { PGlite } from "@electric-sql/pglite";`,
    `import { ${extension.importName} } from "${extension.importPath}";`,
    "",
    `const pg = await PGlite.create({`,
    `  extensions: { ${extension.importName} },`,
    "});",
  ];
  if (extension.tags?.includes("postgres extension")) {
    // uuid-ossp has to be quoted in SQL; every other name is its import.
    const sqlName = extension.name.includes("-")
      ? `\\"${extension.name}\\"`
      : extension.importName;
    lines.push(
      "",
      `await pg.exec("create extension if not exists ${sqlName};");`
    );
  }
  return lines.join("\n");
};

/** Featured first, then by name, as the old catalog sorted them. */
export const sortedExtensions = () =>
  EXTENSIONS.toSorted((a, b) => {
    if (a.featured !== b.featured) {
      return a.featured ? -1 : 1;
    }
    return a.name.localeCompare(b.name);
  });
