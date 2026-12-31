import { notFound } from "next/navigation";

import { getSkills, skillArchive } from "@/lib/skills";

export const dynamic = "force-static";
// Built for every known path. Other paths reach GET, which calls notFound().
// Not `dynamicParams = false`: Netlify answers those paths with a 500.

const ZIP = /^(?<name>[a-z0-9-]+)\.zip$/u;

/** A skill and its references as one zip, at /.well-known/agent-skills/<name>.zip. */
export const GET = async (
  _request: Request,
  { params }: { params: Promise<{ name: string }> }
) => {
  const { name: segment } = await params;
  const name = segment.match(ZIP)?.groups?.name;
  const bytes = name ? skillArchive(name) : null;
  if (!bytes) {
    notFound();
  }
  return new Response(new Uint8Array(bytes), {
    headers: { "Content-Type": "application/zip" },
  });
};

export const generateStaticParams = () =>
  getSkills().map((skill) => ({ name: `${skill.name}.zip` }));
