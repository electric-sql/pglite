import {
  copyFiles,
  findAndReplaceInDir,
} from '@electric-sql/pglite-utils/scripts/fileUtils'

// The WASM build (`pnpm wasm:build:multi` at the root) goes next to the code
async function main() {
  await copyFiles('./release', './dist')
  await findAndReplaceInDir('./dist', /\.\.\/release\//g, './', ['.js', '.cjs'])
}

await main()
