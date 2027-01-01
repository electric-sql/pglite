import fs from 'fs'
import { copyFiles, findAndReplaceInDir } from '@electric-sql/pglite-utils/scripts/fileUtils'
import { unrefEmscriptenSetitimer } from './patch-emscripten'

async function main() {
  await copyFiles('./release', './dist')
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
  for (const file of ['./dist/pglite.js', './dist/initdb.js']) {
    if (!fs.existsSync(file)) continue
    const contents = await fs.promises.readFile(file, 'utf8')
    const patched = unrefEmscriptenSetitimer(contents)
    if (patched !== contents) {
      await fs.promises.writeFile(file, patched, 'utf8')
    }
  }
}

await main()
