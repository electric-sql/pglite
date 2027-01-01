import * as fs from 'node:fs'
import * as zlib from 'node:zlib'
// (the package names a main file that does not exist)
// @ts-expect-error no type declarations for this path
import tinytar from 'tinytar/index.js'
import { setSharedMemoryImport } from '../../dist/index.js'

interface TarFile {
  name: string
  data: Uint8Array
}
const { tar, untar } = tinytar as {
  tar(files: TarFile[]): Uint8Array
  untar(buffer: Uint8Array): TarFile[]
}

const INSTALLATION = new URL(
  '../../dist/pglite-multi-fs.tar.gz',
  import.meta.url,
)

/** A library of the installation: a module built for shared memory */
export function installedLibrary(name: string): Uint8Array {
  const files = untar(zlib.gunzipSync(fs.readFileSync(INSTALLATION)))
  const file = files.find((f) => f.name.endsWith(`lib/postgresql/${name}`))
  if (!file) throw new Error(`${name} is not in the installation`)
  return file.data
}

/**
 * The archive of an extension "flipdemo" that is not in the installation,
 * as an extension package has it. Its library is the one of fuzzystrmatch
 * under another name, published the way a library for both kinds of PGlite
 * is: with a plain memory import.
 */
export function demoExtensionBundle(): Uint8Array {
  const text = (s: string) => new TextEncoder().encode(s)
  const library = setSharedMemoryImport(
    installedLibrary('fuzzystrmatch.so'),
    false,
  )
  return zlib.gzipSync(
    tar([
      { name: 'lib/postgresql/flipdemo.so', data: library },
      {
        name: 'share/postgresql/extension/flipdemo.control',
        data: text(
          "comment = 'test'\ndefault_version = '1.0'\n" +
            "module_pathname = '$libdir/flipdemo'\nrelocatable = true\n",
        ),
      },
      {
        name: 'share/postgresql/extension/flipdemo--1.0.sql',
        data: text(
          'CREATE FUNCTION flipdemo_distance(text, text) RETURNS int ' +
            "AS 'MODULE_PATHNAME', 'levenshtein' LANGUAGE C IMMUTABLE STRICT;\n",
        ),
      },
    ]),
  )
}
