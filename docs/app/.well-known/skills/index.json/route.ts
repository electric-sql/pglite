import { getSkills } from "@/lib/skills";

export const dynamic = "force-static";

/** The index the `npx skills` CLI reads: each skill's files, by relative path. */
export const GET = () =>
  Response.json({
    skills: getSkills().map((skill) => ({
      description: skill.description,
      files: skill.files,
      name: skill.name,
    })),
  });
