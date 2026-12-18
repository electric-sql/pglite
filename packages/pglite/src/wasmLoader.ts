import { pglUtils } from '@electric-sql/pglite-utils'

// Emscripten waits for a success callback and gives us no error callback.
// Race its factory against this hook's failure so startup can reject too.
export function wasmLoader(
  supplied: WebAssembly.Module | undefined,
  getUrl: () => URL,
) {
  let reject!: (reason: unknown) => void
  const failure = new Promise<never>((_, onError) => {
    reject = onError
  })

  const instantiateWasm: EmscriptenModule['instantiateWasm'] = (
    imports,
    success,
  ) => {
    pglUtils
      .instantiateWasm(imports, supplied ?? getUrl)
      .then(
        ({ instance, module }) => {
          // @ts-expect-error Emscripten also takes the compiled module.
          success(instance, module)
        },
        (cause) => {
          if (supplied) throw cause
          const file = getUrl().pathname.split('/').pop()
          const error = new Error(
            `Failed to load ${file} (if you use a bundler, see https://pglite.dev/docs/bundler-support): ${cause}`,
          )
          throw Object.assign(error, { cause })
        },
      )
      .catch(reject)
    return {}
  }

  return { instantiateWasm, failure }
}
