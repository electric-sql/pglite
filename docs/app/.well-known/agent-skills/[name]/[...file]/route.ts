import { notFound } from "next/navigation";

import { getSkills, readSkillFile } from "@/lib/skills";

export const dynamic = "force-static";
// Built for every known path. Other paths reach GET, which calls notFound().
// Not `dynamicParams = false`: Netlify answers those paths with a 500.

/** One file of a skill, as Markdown. Every file is rendered at build time. */
export const GET = async (
  _request: Request,
  { params }: { params: Promise<{ file: string[]; name: string }> }
) => {
  const { file, name } = await params;
  const text = readSkillFile(name, file.join("/"));
  if (text === null) {
    notFound();
  }
  return new Response(text, {
    headers: { "Content-Type": "text/markdown; charset=utf-8" },
  });
};

export const generateStaticParams = () =>
  getSkills().flatMap((skill) =>
    skill.files.map((file) => ({ file: file.split("/"), name: skill.name }))
  );
