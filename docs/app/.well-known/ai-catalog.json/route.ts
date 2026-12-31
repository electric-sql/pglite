import { buildAiCatalog } from "@/lib/agent-discovery";

export const dynamic = "force-static";

/** Served by a handler, not public/, so it can set the spec's media type. */
export const GET = () =>
  Response.json(buildAiCatalog(), {
    headers: { "Content-Type": "application/ai-catalog+json" },
  });
