import { retagNeonUtm } from "@/lib/neon-utm";
import { docsLlms } from "@/lib/source";

export const revalidate = false;

// The docs tag their Neon links for the docs; here they count as llms.txt.
export const GET = async () =>
  new Response(retagNeonUtm(await docsLlms.full(), "llms_txt"));
