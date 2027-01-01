/**
 * Emscripten's `__setitimer_js` creates a `setTimeout` handle without calling
 * `.unref()`, which keeps the Node.js event loop alive for ~10 s after any
 * write when `db.close()` is not called (issue #1232). Unref the handle so it
 * never prevents the process from exiting cleanly; in browsers `unref` is
 * undefined so `?.unref?.()` is a safe no-op.
 *
 * Uses a loop so every inlined Emscripten module (e.g. `initdb` + `pglite`
 * in `index.cjs`) is patched, and a comma expression so the patch is valid
 * both in statement position (unminified `pglite.js` / `initdb.js`) and
 * inside `return` expressions (minified `pglite.cjs` / `index.cjs` / chunks).
 */
export function unrefEmscriptenSetitimer(contents: string): string {
  const marker = 'var __setitimer_js='
  const sigMarker = '__setitimer_js.sig='
  let result = ''
  let cursor = 0

  while (cursor < contents.length) {
    const start = contents.indexOf(marker, cursor)
    if (start === -1) {
      result += contents.slice(cursor)
      break
    }

    const sigIdx = contents.indexOf(sigMarker, start)
    if (sigIdx === -1) {
      result += contents.slice(cursor)
      break
    }

    result += contents.slice(cursor, start)
    const fnBody = contents.slice(start, sigIdx)
    if (fnBody.includes('unref')) {
      result += fnBody
    } else {
      result += fnBody.replace(
        /timers\[(\w+)\]=\{id(?::(\w+))?,timeout_ms(?::\w+)?\}/,
        (match, _which, idProp?: string) => {
          const idVar = idProp ?? 'id'
          return `(${idVar}?.unref?.(),${match})`
        },
      )
    }
    cursor = sigIdx
  }

  return result
}
