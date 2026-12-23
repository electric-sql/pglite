import { readdir, readFile, writeFile } from 'node:fs/promises'
import { pglUtils } from '@electric-sql/pglite-utils'
import {
  copyFiles,
  findAndReplaceInDir,
} from '@electric-sql/pglite-utils/scripts/fileUtils'

async function main() {
  await copyFiles('./release', './dist')
  // The modules are linked to import a shared memory. They are distributed
  // importing a plain one, the default: such a module is used as it is, also
  // when it is compiled ahead (`pgliteWasmModule`, `initdbWasmModule`).
  for (const file of await readdir('./dist')) {
    if (!file.endsWith('.wasm')) continue
    const wasm = `./dist/${file}`
    await writeFile(
      wasm,
      pglUtils.setSharedMemoryImport(await readFile(wasm), false),
    )
  }
  await findAndReplaceInDir('./dist', /\.\.\/release\//g, './', ['.js', '.cjs'])
  await findAndReplaceInDir('./dist/contrib', /\.\.\/release\//g, '', [
    '.js',
    '.cjs',
  ])
  await findAndReplaceInDir(
    './dist',
    `require("./postgres.js")`,
    `require("./postgres.cjs").default`,
    ['.cjs'],
  )
}

await main()
