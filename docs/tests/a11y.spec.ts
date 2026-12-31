import { AxeBuilder } from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

const PAGES = ["/", "/docs", "/docs/api", "/extensions", "/repl"];

for (const path of PAGES) {
  for (const theme of ["dark", "light"] as const) {
    test(`${path} has no serious accessibility issues in ${theme} mode`, async ({
      page,
    }) => {
      await page.addInitScript(
        (value) => localStorage.setItem("theme", value),
        theme
      );
      await page.goto(path);
      // Let entrance animations finish, so contrast is measured at rest.
      await page.waitForTimeout(1500);
      const results = await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa"])
        // CodeMirror's editor and Shiki's GitHub token colors come from
        // their themes, not from this site.
        .exclude(".cm-editor")
        .exclude("pre")
        .analyze();
      const serious = results.violations.filter((violation) =>
        ["critical", "serious"].includes(violation.impact ?? "")
      );
      expect(
        serious.map(
          (violation) =>
            `${violation.id}: ${violation.nodes
              .map((node) => node.target.join(" "))
              .slice(0, 5)
              .join(", ")}`
        )
      ).toEqual([]);
    });
  }
}
