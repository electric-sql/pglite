// Checks a running site's agent-facing surface: llms.txt and the Markdown it
// links, content negotiation, the skill and its indexes, the discovery
// documents, the Link header, the hosted prompts, and the docs MCP server.
//
//   pnpm start --port 3100 & pnpm check:agents http://localhost:3100
/* oxlint-disable eslint/no-await-in-loop, unicorn/no-await-expression-member -- the checks run in order on purpose (MCP calls must follow initialize), and read best inline */
import { createHash } from "node:crypto";

import { base, builtSiteUrl, ownPath } from "./site.mjs";

/** The URL the site was built for, which its absolute links use. */
const siteUrl = await builtSiteUrl();
/** This site's path for a URL, or undefined for another site's. */
const toOwnPath = ownPath(siteUrl);

const failures = [];
const passes = [];
const check = (name, ok, detail = "") => {
  (ok ? passes : failures).push(
    ok ? name : `${name}${detail ? `: ${detail}` : ""}`
  );
};

const get = async (path, headers = {}) => {
  const response = await fetch(`${base}${path}`, { headers });
  return {
    bytes: new Uint8Array(await response.clone().arrayBuffer()),
    headers: response.headers,
    status: response.status,
    text: await response.text(),
    type: response.headers.get("content-type") ?? "",
  };
};

const isMarkdown = (response) =>
  response.status === 200 && response.type.startsWith("text/markdown");

// llms.txt, and every Markdown page it links.
const llms = await get("/llms.txt");
check("llms.txt answers", llms.status === 200);
const markdownLinks = [
  ...new Set(
    [...llms.text.matchAll(/https?:\/\/[^\s)`]+\.md\b/gu)].map(
      (match) => match[0]
    )
  ),
].filter((url) => toOwnPath(url) !== undefined);
check(
  "llms.txt links Markdown pages",
  markdownLinks.length > 20,
  `${markdownLinks.length} links`
);
const linked = await Promise.all(
  markdownLinks.map(async (url) => {
    const path = toOwnPath(url);
    return { path, response: await get(path) };
  })
);
for (const { path, response } of linked) {
  check(
    `${path} is Markdown`,
    isMarkdown(response),
    `${response.status} ${response.type}`
  );
}

// Content negotiation.
for (const path of ["/", "/extensions", "/docs", "/docs/api"]) {
  const markdown = await get(path, { Accept: "text/markdown" });
  check(
    `${path} answers Accept: text/markdown`,
    isMarkdown(markdown) &&
      (markdown.headers.get("vary") ?? "").includes("Accept"),
    `${markdown.status} ${markdown.type}`
  );
  const html = await get(path, { Accept: "text/html" });
  check(
    `${path} answers Accept: text/html with HTML`,
    html.type.startsWith("text/html")
  );
}

// The skill: both indexes, the archive's digest, and every file.
const agentSkills = JSON.parse(
  (await get("/.well-known/agent-skills/index.json")).text
);
check(
  "agent-skills index has the pglite skill",
  agentSkills.skills?.some((skill) => skill.name === "pglite")
);
for (const skill of agentSkills.skills ?? []) {
  const archive = await get(skill.url);
  const digest = `sha256:${createHash("sha256").update(archive.bytes).digest("hex")}`;
  check(
    `${skill.name}'s digest matches ${skill.url}`,
    archive.status === 200 && digest === skill.digest
  );
}
const cliSkills = JSON.parse(
  (await get("/.well-known/skills/index.json")).text
);
for (const skill of cliSkills.skills ?? []) {
  for (const file of skill.files) {
    const response = await get(`/.well-known/skills/${skill.name}/${file}`);
    check(
      `/.well-known/skills/${skill.name}/${file} answers`,
      isMarkdown(response)
    );
  }
}
check("/skill.md answers", isMarkdown(await get("/skill.md")));

// Discovery documents and the Link header.
const card = JSON.parse((await get("/.well-known/mcp/server-card.json")).text);
check(
  "server card points at /mcp",
  card.$schema?.includes("server-card") &&
    card.remotes?.[0]?.url === `${siteUrl}/mcp`
);
const catalog = await get("/.well-known/ai-catalog.json");
check(
  "AI catalog has its media type",
  catalog.type.startsWith("application/ai-catalog+json")
);
for (const entry of JSON.parse(catalog.text).entries ?? []) {
  const entryPath = toOwnPath(entry.url);
  const response = entryPath === undefined ? undefined : await get(entryPath);
  check(
    `AI catalog entry ${entry.identifier} answers`,
    response?.status === 200,
    entryPath === undefined ? `${entry.url} isn't on this site` : ""
  );
}
const home = await get("/");
const link = [...home.headers.entries()]
  .filter(([key]) => key === "link")
  .map(([, value]) => value)
  .join(", ");
for (const rel of ["describedby", "profile", "mcp-server-card", "ai-catalog"]) {
  check(`/ sends Link rel="${rel}"`, link.includes(`rel="${rel}"`));
}

// Hosted prompts.
for (const path of ["/prompts/setup.md", "/prompts/move-to-neon.md"]) {
  check(`${path} answers`, isMarkdown(await get(path)));
}

// The docs MCP server, over Streamable HTTP.
let id = 0;
const mcp = async (method, params = {}) => {
  id += 1;
  const response = await fetch(`${base}/mcp`, {
    body: JSON.stringify({ id, jsonrpc: "2.0", method, params }),
    headers: {
      Accept: "application/json, text/event-stream",
      "Content-Type": "application/json",
      "MCP-Protocol-Version": "2025-06-18",
    },
    method: "POST",
  });
  const body = await response.text();
  const data = body.split("\n").find((line) => line.startsWith("data: "));
  return JSON.parse(data ? data.slice(6) : body);
};
await mcp("initialize", {
  capabilities: {},
  clientInfo: { name: "check-agents", version: "0" },
  protocolVersion: "2025-06-18",
});
const tools =
  (await mcp("tools/list")).result?.tools?.map((tool) => tool.name) ?? [];
for (const tool of ["list_pages", "get_page", "search", "find_extensions"]) {
  check(`MCP lists ${tool}`, tools.includes(tool));
}
const callText = async (name, args) =>
  (await mcp("tools/call", { arguments: args, name })).result?.content?.[0]
    ?.text ?? "";
check(
  "MCP get_page reads /docs/api",
  (await callText("get_page", { url: "/docs/api" })).includes("# PGlite API")
);
check(
  "MCP search finds pgvector",
  (await callText("search", { query: "pgvector" })).includes("/docs")
);
check(
  "MCP find_extensions finds pgvector",
  (await callText("find_extensions", { query: "vector" })).includes(
    "## pgvector"
  )
);

if (failures.length > 0) {
  process.stderr.write(`${failures.length} failed:\n${failures.join("\n")}\n`);
  process.exitCode = 1;
} else {
  process.stdout.write(`${passes.length} agent checks passed.\n`);
}
