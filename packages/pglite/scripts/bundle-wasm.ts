import {
  copyFiles,
  findAndReplaceInDir,
} from '@electric-sql/pglite-utils/scripts/fileUtils'
import { existsSync } from 'node:fs'

async function main() {
  await copyFiles('./release', './dist')
  await findAndReplaceInDir('./dist', /\.\.\/release\//g, './', ['.js', '.cjs'])
  await findAndReplaceInDir('./dist/contrib', /\.\.\/release\//g, '', [
    '.js',
    '.cjs',
  ])
  // (one directory deeper: '../../release/x' becomes '../x')
  if (existsSync('./dist/multiproc')) {
    await findAndReplaceInDir('./dist/multiproc', /\.\.\/release\//g, '', [
      '.js',
      '.cjs',
    ])
  }
  await findAndReplaceInDir(
    './dist',
    `require("./postgres.js")`,
    `require("./postgres.cjs").default`,
    ['.cjs'],
  )
}

await main()
