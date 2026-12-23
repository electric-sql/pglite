import { defineConfig, devices } from "@playwright/test";

const PORT = 3457;

/**
 * Set to test a deployed site, such as a Netlify preview, instead of
 * starting the local build.
 */
const deployedUrl = process.env.PLAYWRIGHT_BASE_URL;

/**
 * Smoke and accessibility tests against the production build. Run
 * `pnpm build` first, or set PLAYWRIGHT_BASE_URL to test a deployed site. PLAYWRIGHT_CHROMIUM_PATH points at a local Chromium
 * when Playwright's own download isn't available.
 */
export default defineConfig({
  forbidOnly: Boolean(process.env.CI),
  fullyParallel: true,
  projects: [
    {
      name: "chromium",
      use: {
        ...devices["Desktop Chrome"],
        launchOptions: process.env.PLAYWRIGHT_CHROMIUM_PATH
          ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH }
          : {},
      },
    },
  ],
  reporter: process.env.CI ? "github" : "list",
  retries: process.env.CI ? 1 : 0,
  testDir: "tests",
  timeout: 60_000,
  use: { baseURL: deployedUrl ?? `http://localhost:${PORT}` },
  webServer: deployedUrl
    ? undefined
    : {
        command: `pnpm start --port ${PORT}`,
        reuseExistingServer: false,
        url: `http://localhost:${PORT}/robots.txt`,
      },
});
