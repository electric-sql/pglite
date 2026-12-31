import "server-only";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { zipSync } from "fflate";
import type { Zippable } from "fflate";

/**
 * Agent skills that ship with the site, from the pglite repo's
 * `skills/<name>/` (the same files `npx skills add electric-sql/pglite`
 * installs). Each has a SKILL.md with `name` and `description` frontmatter,
 * and may have more files beside it. The routes under /.well-known/ serve
 * them at build time.
 */
const SKILLS_DIR = path.join(process.cwd(), "..", "skills");
const FRONTMATTER = /^---\n(?<body>[\s\S]*?)\n---\n/u;

export interface Skill {
  description: string;
  /** Paths relative to the skill's folder, SKILL.md first. */
  files: string[];
  name: string;
}

/** SKILL.md first, then the rest by path. */
const skillFileOrder = (a: string, b: string) => {
  if (a === "SKILL.md") {
    return -1;
  }
  if (b === "SKILL.md") {
    return 1;
  }
  return a.localeCompare(b);
};

const listFiles = (dir: string, prefix = ""): string[] =>
  readdirSync(path.join(dir, prefix), { withFileTypes: true })
    .flatMap((entry) => {
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      return entry.isDirectory() ? listFiles(dir, relative) : [relative];
    })
    .toSorted(skillFileOrder);

const frontmatterField = (text: string, field: string) => {
  const body = text.match(FRONTMATTER)?.groups?.body ?? "";
  const line = body.split("\n").find((entry) => entry.startsWith(`${field}:`));
  return line?.slice(field.length + 1).trim() ?? "";
};

export const getSkills = (): Skill[] =>
  readdirSync(SKILLS_DIR, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => {
      const text = readFileSync(
        path.join(SKILLS_DIR, entry.name, "SKILL.md"),
        "utf-8"
      );
      return {
        description: frontmatterField(text, "description"),
        files: listFiles(path.join(SKILLS_DIR, entry.name)),
        name: frontmatterField(text, "name") || entry.name,
      };
    });

export const readSkillFile = (name: string, file: string) => {
  const skill = getSkills().find((entry) => entry.name === name);
  if (!skill?.files.includes(file)) {
    return null;
  }
  return readFileSync(path.join(SKILLS_DIR, name, file), "utf-8");
};

/** The `sha256:<hex>` digest agentskills.io discovery lists for a file. */
export const skillDigest = (text: string) =>
  `sha256:${createHash("sha256").update(text).digest("hex")}`;

/** Every zip entry gets this time, so the archive and its digest only change with the files. */
const ARCHIVE_MTIME = new Date("2026-01-01T00:00:00Z");

/**
 * A skill and every file beside it, zipped under `<name>/`. Discovery lists
 * this as an `archive`, so installers get the references too, not just
 * SKILL.md.
 */
export const skillArchive = (name: string) => {
  const skill = getSkills().find((entry) => entry.name === name);
  if (!skill) {
    return null;
  }
  const entries: Zippable = Object.fromEntries(
    skill.files.map((file) => [
      `${name}/${file}`,
      [
        new Uint8Array(readFileSync(path.join(SKILLS_DIR, name, file))),
        { mtime: ARCHIVE_MTIME },
      ],
    ])
  );
  return zipSync(entries, { level: 9, mtime: ARCHIVE_MTIME });
};

export const archiveDigest = (bytes: Uint8Array) =>
  `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
