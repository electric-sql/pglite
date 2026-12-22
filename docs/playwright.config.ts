import { defineConfig, devices } from "@playwright/test";

const PORT = 3457;

/**
 * Smoke and accessibility tests against the production build. Run
 * `pnpm build` first. PLAYWRIGHT_CHROMIUM_PATH points at a local Chromium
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
  use: { baseURL: `http://localhost:${PORT}` },
  webServer: {
    command: `pnpm start --port ${PORT}`,
    reuseExistingServer: false,
    url: `http://localhost:${PORT}/robots.txt`,
  },
});
