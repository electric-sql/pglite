import { skillArchiveUrl } from "@/lib/agent";
import { archiveDigest, getSkills, skillArchive } from "@/lib/skills";

export const dynamic = "force-static";

/** Agent skills discovery (https://agentskills.io), schema 0.2.0. Each SKILL.md is also served alone. */
export const GET = () =>
  Response.json({
    $schema: "https://schemas.agentskills.io/discovery/0.2.0/schema.json",
    skills: getSkills().map((skill) => ({
      description: skill.description,
      digest: archiveDigest(skillArchive(skill.name) ?? new Uint8Array()),
      name: skill.name,
      // An archive, so installers get the references beside SKILL.md.
      type: "archive",
      url: skillArchiveUrl(skill.name),
    })),
  });
