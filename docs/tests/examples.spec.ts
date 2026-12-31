import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

/**
 * The HTML examples and benchmark runners synced from the pglite repo. Each
 * test opens one, waits for the output it ends with, and fails on any
 * uncaught error, console error or failed request.
 */

/**
 * The benchmarks' "PGlite IDB relaxed durability" worker throws an uncaught
 * ErrnoError mid-run, on the old pglite.dev too. The run still finishes.
 */
const KNOWN_BENCHMARK_ERROR = "uncaught ErrnoError: ErrnoError";

const watchForErrors = (page: Page) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => {
    errors.push(`uncaught ${error.name}: ${error.message}`);
  });
  page.on("console", (message) => {
    if (message.type() === "error") {
      errors.push(`console: ${message.text()}`);
    }
  });
  page.on("response", (response) => {
    if (response.status() >= 400) {
      errors.push(`${response.status()} ${response.url()}`);
    }
  });
  return errors;
};

/** Examples that log to the page's `#log`, and what they've logged when done. */
const LOGGING_EXAMPLES = [
  { entries: 7, path: "basic.html", text: '"name": "test"' },
  { entries: 6, path: "copy.html", text: '"name": "name1000"' },
  { entries: 1, path: "dump-data-dir.html", text: '"rowCount": 1' },
  { entries: 4, path: "fts.html", text: "The Fat Cats and Rats" },
  { path: "memfs2opfs.html", text: "Visits so far:" },
  { path: "memfs2opfs.html?worker", text: "Visits so far:" },
  { entries: 2, path: "notify.html", text: "Hello, world again!" },
  { entries: 10, path: "opfs.html", text: '"name": "test3"' },
  { entries: 3, path: "plpgsql.html", text: '"result": 120' },
  { entries: 7, path: "query-params.html", text: "with options" },
  { entries: 2, path: "vector.html", text: '"distance"' },
] as const;

for (const example of LOGGING_EXAMPLES) {
  test(`example ${example.path} runs`, async ({ page }) => {
    const errors = watchForErrors(page);
    await page.goto(`/examples/${example.path}`);
    const log = page.locator("#log");
    await expect(log).toContainText(example.text, { timeout: 30_000 });
    if ("entries" in example) {
      await expect(log.locator(".log-entry")).toHaveCount(example.entries);
    }
    expect(errors).toEqual([]);
  });
}

for (const path of [
  "live.html",
  "live-changes.html",
  "live-incremental.html",
]) {
  test(`example ${path} updates live`, async ({ page }) => {
    const errors = watchForErrors(page);
    await page.goto(`/examples/${path}`);
    const start = page.getByRole("button", { name: "start" });
    const add = page.getByRole("button", { name: "Add" });
    // The buttons work once the example has filled its table, which it
    // doesn't announce, so click until Start takes.
    await expect(async () => {
      await start.click();
      await expect(add).toBeEnabled({ timeout: 1000 });
    }).toPass({ timeout: 30_000 });
    const updates = page.locator("#log .log-entry", { hasText: "Update took" });
    await expect(updates).toHaveCount(1, { timeout: 30_000 });
    await add.click();
    await expect(updates).toHaveCount(2);
    await expect(page.locator("#output")).toContainText("1001");
    expect(errors).toEqual([]);
  });
}

test("example worker.html runs PGlite in a worker", async ({ page }) => {
  const errors = watchForErrors(page);
  await page.goto("/examples/worker.html");
  await expect(page.locator("#log")).toContainText("Ready!", {
    timeout: 30_000,
  });
  await expect(page.locator("#leader")).toHaveText("true");
  await page.getByRole("button", { name: "Insert Data" }).click();
  await expect(page.locator("#output")).toContainText('"data"');
  expect(errors).toEqual([]);
});

test("example pg_dump.html dumps and restores", async ({ page }) => {
  const errors = watchForErrors(page);
  // This example logs to the console only.
  const logs: string[] = [];
  page.on("console", (message) => {
    logs.push(message.text());
  });
  await page.goto("/examples/pg_dump.html");
  await expect(page.getByText("Download SQL Dump")).toBeVisible({
    timeout: 30_000,
  });
  await expect
    .poll(() => logs.indexOf("Querying restored database..."))
    .toBeGreaterThan(-1);
  // The rows from the restored database come after.
  await expect
    .poll(() => logs.length - logs.indexOf("Querying restored database..."))
    .toBe(2);
  expect(errors).toEqual([]);
});

for (const path of ["repl.html", "repl-idb.html"]) {
  test(`example ${path} answers a query`, async ({ page }) => {
    const errors = watchForErrors(page);
    await page.goto(`/examples/${path}`);
    // The REPL takes queries once the page's PGlite is ready.
    await page.waitForFunction(
      () =>
        (
          document.querySelector("#repl") as
            | (Element & { pg?: { waitReady: Promise<void> } })
            | null
        )?.pg?.waitReady.then(() => true),
      null,
      { timeout: 30_000 }
    );
    // Fill, not type: the REPL's Enter handler reads the input from React
    // state a render late, so it only ever sees all of it or none of it.
    // Enter on an empty input is a no-op, so press until the query runs.
    const input = page.locator("pglite-repl .cm-content");
    await input.fill("select 6 * 7 as answer;");
    await expect(async () => {
      await input.press("Enter");
      await expect(page.getByText("1 rows")).toBeVisible({ timeout: 2000 });
    }).toPass({ timeout: 30_000 });
    await expect(page.getByRole("cell", { name: "42" })).toBeVisible();
    expect(errors).toEqual([]);
  });
}

/**
 * `next start` redirects /benchmark and /benchmark/ to /benchmark/index.html.
 * Netlify serves public/benchmark/index.html at /benchmark/ before the
 * redirect runs. The runner's `<base href="/benchmark/">` makes both work.
 */
const BENCHMARK_RUNNER = /^\/benchmark\/(?:index\.html)?$/u;

for (const { path, url } of [
  { path: "/benchmark", url: BENCHMARK_RUNNER },
  { path: "/benchmark/rtt.html", url: /^\/benchmark\/rtt\.html$/u },
]) {
  test(`benchmark ${path} runs every configuration`, async ({ page }) => {
    test.setTimeout(300_000);
    const errors = watchForErrors(page);
    await page.goto(path);
    expect(new URL(page.url()).pathname).toMatch(url);
    const start = page.getByRole("button", { name: "Start" });
    await start.click();
    await expect(start).toBeDisabled();
    await expect(start).toBeEnabled({ timeout: 280_000 });
    await expect(page.locator("#error")).toBeEmpty();
    // One header per configuration, plus the test names' column.
    const columns = await page.locator("#vfs th").count();
    expect(columns).toBeGreaterThan(1);
    const cells = await page
      .locator("tbody tr")
      .evaluateAll((rows) => rows.map((row) => row.children.length));
    expect(cells.length).toBeGreaterThan(0);
    expect(new Set(cells)).toEqual(new Set([columns]));
    expect(errors.filter((error) => error !== KNOWN_BENCHMARK_ERROR)).toEqual(
      []
    );
  });
}

test("/benchmark/ lands on the runner", async ({ page }) => {
  await page.goto("/benchmark/");
  expect(new URL(page.url()).pathname).toMatch(BENCHMARK_RUNNER);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    "PGlite benchmarks"
  );
});

test("the PGlite build is served with the right types", async ({ request }) => {
  const types = {
    "/dist/index.js": /^application\/javascript/u,
    "/dist/pglite.wasm": /^application\/wasm$/u,
    "/dist/vector/index.js": /^application\/javascript/u,
    "/examples/pglite-tools/pg_dump.wasm": /^application\/wasm$/u,
    "/pglite.js": /^application\/javascript/u,
    "/pglite.wasm": /^application\/wasm$/u,
  };
  const responses = await Promise.all(
    Object.keys(types).map((path) => request.head(path))
  );
  for (const [index, [path, type]] of Object.entries(types).entries()) {
    expect(responses[index].status(), path).toBe(200);
    expect(responses[index].headers()["content-type"], path).toMatch(type);
  }
});
