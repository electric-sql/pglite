import { extensionsMarkdown } from "@/lib/markdown";
import { canonicalLink } from "@/lib/shared";

export const revalidate = false;

export const GET = () =>
  new Response(extensionsMarkdown(), {
    headers: {
      "Content-Type": "text/markdown; charset=utf-8",
      Link: canonicalLink("/extensions"),
    },
  });
