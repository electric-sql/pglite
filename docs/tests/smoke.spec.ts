import { expect, test } from "@playwright/test";

test("the hero terminal runs real SQL", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toContainText(
    "Postgres"
  );
  await expect(page.getByText("Live", { exact: true })).toBeVisible({
    timeout: 30_000,
  });
  const prompt = page.getByLabel("Type SQL and press Enter", { exact: false });
  await prompt.fill("select 6 * 7 as answer;");
  await prompt.press("Enter");
  await expect(page.getByText("(1 row)")).toContainText("42");
});

for (const path of ["/", "/docs/about"]) {
  test(`${path} loads its styles and scripts`, async ({ baseURL, page }) => {
    const { origin } = new URL(baseURL ?? "http://localhost");
    const failed: string[] = [];
    const loaded = new Set<string>();
    page.on("response", (response) => {
      const url = new URL(response.url());
      if (url.origin !== origin) {
        return;
      }
      if (response.status() >= 400) {
        failed.push(`${response.status()} ${url.pathname}`);
      } else if (url.pathname.startsWith("/_next/static/")) {
        loaded.add(url.pathname.split(".").pop() ?? "");
      }
    });
    await page.goto(path, { waitUntil: "networkidle" });
    expect(failed).toEqual([]);
    expect([...loaded]).toEqual(expect.arrayContaining(["css", "js"]));
  });
}

test("the REPL starts with many extensions on", async ({ page }) => {
  const enabled = [
    "pgvector",
    "amcheck",
    "bloom",
    "citext",
    "cube",
    "hstore",
    "ltree",
    "pg_trgm",
    "pgcrypto",
    "PostGIS",
    "Apache AGE",
    "pgmq",
  ];
  await page.addInitScript((names) => {
    localStorage.setItem("enabledExtensions", JSON.stringify(names));
  }, enabled);
  await page.goto("/repl");
  await expect(
    page.getByText(`Running with ${enabled.join(", ")}`)
  ).toBeVisible({ timeout: 30_000 });
});

test("the header's Neon OSS menu lists the other projects", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Neon OSS projects" }).click();
  await expect(page.getByRole("menuitem", { name: /Copybook/u })).toBeVisible();
});

test("docs pages render with search", async ({ page }) => {
  await page.goto("/docs/live-queries");
  await expect(
    page.getByRole("heading", { level: 1, name: "Live queries" })
  ).toBeVisible();
  const dialog = page.getByRole("dialog");
  // The button renders before React hydrates it; on a slow machine the first
  // click can land before its handler, so click until the dialog opens.
  await expect(async () => {
    await page
      .getByRole("button", { name: /^Search/u })
      .first()
      .click();
    await expect(dialog).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 20_000 });
  await dialog
    .getByRole("textbox")
    .or(dialog.getByRole("combobox"))
    .fill("pgvector");
  await expect(
    page.getByRole("dialog").getByRole("option").first()
  ).toBeVisible();
});

test("the extension catalog filters by tag", async ({ page }) => {
  await page.goto("/extensions");
  await expect(page.getByText("48 extensions")).toBeVisible();
  await page.getByRole("button", { name: /pglite plugin/u }).click();
  await expect(page.getByText("1 of 48 extensions")).toBeVisible();
});

test("old URLs redirect to where the pages moved", async ({ page }) => {
  await page.goto("/benchmarks");
  await expect(page).toHaveURL(/\/docs\/benchmarks$/u);
  await page.goto("/extensions/development");
  await expect(page).toHaveURL(/\/docs\/extensions\/development$/u);
});

test("the docs serve Markdown for agents", async ({ request }) => {
  const response = await request.get("/docs/api.md");
  expect(response.headers()["content-type"]).toContain("text/markdown");
  expect(await response.text()).toContain("# PGlite API");
});

test("the hero copies the setup prompt for an agent", async ({
  context,
  page,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto("/");
  await expect(async () => {
    await page
      .getByRole("button", { name: "Copy prompt for your agent" })
      .click();
    await expect(page.getByText("Copied", { exact: true })).toBeVisible({
      timeout: 1000,
    });
  }).toPass({ timeout: 20_000 });
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied).toBe(
    "Set me up with PGlite. Fetch https://pglite.dev/prompts/setup.md and follow it."
  );
});

const MARKDOWN_COPIES = [
  ["/", "/index.md"],
  ["/extensions", "/extensions.md"],
  ["/docs/api", "/docs/api.md"],
] as const;

for (const [path, markdown] of MARKDOWN_COPIES) {
  test(`${path} links its Markdown copy`, async ({ page }) => {
    await page.goto(path);
    await expect(
      page.locator('link[rel="alternate"][type="text/markdown"]')
    ).toHaveAttribute(
      "href",
      new RegExp(`${markdown.replace(".", "\\.")}$`, "u")
    );
  });
}
