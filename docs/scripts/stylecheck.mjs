// The workspace's `pnpm -r stylecheck` runs this, and so does the pre-commit
// hook as `pnpm -r stylecheck --write`. The site lints and formats with
// Ultracite (oxlint and oxfmt), not the workspace's ESLint and Prettier.
//
//   pnpm stylecheck           # ultracite check
//   pnpm stylecheck --write   # ultracite fix
import { spawnSync } from "node:child_process";

const command = process.argv.includes("--write") ? "fix" : "check";
const { status } = spawnSync("pnpm", ["exec", "ultracite", command], {
  stdio: "inherit",
});
process.exitCode = status ?? 1;
