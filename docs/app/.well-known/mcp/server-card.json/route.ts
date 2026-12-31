import { buildDocsMcpServerCard } from "@/lib/agent-discovery";

export const dynamic = "force-static";

export const GET = () => Response.json(buildDocsMcpServerCard());
