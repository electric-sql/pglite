// Checks a running site: every old pglite.dev URL still answers (directly
// or through redirects), every page in the sitemap answers, and every
// internal link on those pages points at something that exists.
//
//   pnpm start --port 3100 & pnpm check:links http://localhost:3100
import { readFileSync } from "node:fs";

const base = (process.argv[2] ?? "http://localhost:3000").replace(/\/$/u, "");
const siteUrl = process.env.NEXT_PUBLIC_SITE_URL ?? "https://pglite.dev";
const HREF = /href="(?<href>\/[^"#?]*)(?:[#?][^"]*)?"/gu;
const LOC = /<loc>(?<loc>[^<]+)<\/loc>/gu;

const failures = [];
/** One request per path, shared by everything that links to it. */
const requests = new Map();

const fetchPage = (path) => {
  if (!requests.has(path)) {
    requests.set(
      path,
      fetch(`${base}${path}`, { redirect: "follow" }).then(
        async (response) => ({
          body: response.ok ? await response.text() : "",
          ok: response.ok,
          status: response.status,
        })
      )
    );
  }
  return requests.get(path);
};

const oldUrls = readFileSync("scripts/old-urls.txt", "utf-8")
  .split("\n")
  .map((line) => line.trim())
  .filter((line) => line && !line.startsWith("#"));

const oldResults = await Promise.all(oldUrls.map((path) => fetchPage(path)));
for (const [index, { ok, status }] of oldResults.entries()) {
  if (!ok) {
    failures.push(`old URL ${oldUrls[index]} answers ${status}`);
  }
}

const sitemapResponse = await fetch(`${base}/sitemap.xml`);
const sitemap = await sitemapResponse.text();
const pages = [...sitemap.matchAll(LOC)].map(
  (match) => match.groups.loc.replace(siteUrl, "") || "/"
);

const isChecked = (link) => !link.startsWith("/_next/");

const checkPage = async (page) => {
  const { body, ok, status } = await fetchPage(page);
  if (!ok) {
    return [`sitemap page ${page} answers ${status}`];
  }
  const links = [
    ...new Set([...body.matchAll(HREF)].map((match) => match.groups.href)),
  ].filter(isChecked);
  const targets = await Promise.all(links.map((link) => fetchPage(link)));
  return targets.flatMap((target, index) =>
    target.ok
      ? []
      : [`${page} links to ${links[index]}, which answers ${target.status}`]
  );
};

const pageFailures = await Promise.all(pages.map(checkPage));
failures.push(...pageFailures.flat());

if (failures.length > 0) {
  process.stderr.write(`${failures.join("\n")}\n`);
  process.exitCode = 1;
} else {
  process.stdout.write(
    `${oldUrls.length} old URLs, ${pages.length} pages, and ${requests.size} links all answer.\n`
  );
}
