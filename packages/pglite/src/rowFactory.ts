export type RowBuilder = (values: any[]) => Record<string, any>

const builderCache = new Map<string, RowBuilder>()
const VALID_IDENT = /^[A-Za-z_$][A-Za-z0-9_$]*$/
let evalSupported: boolean | null = null
let evalDisabled = false

export function setEvalDisabled(disabled: boolean): void {
  if (disabled && !evalDisabled) builderCache.clear()
  evalDisabled = disabled
}

function checkEval(): boolean {
  if (evalDisabled) return false
  if (evalSupported === null) {
    try {
      new Function('return 0')
      evalSupported = true
    } catch {
      evalSupported = false
    }
  }
  return evalSupported
}

function propKey(n: string): string {
  return n === '__proto__'
    ? '["__proto__"]'
    : VALID_IDENT.test(n)
      ? n
      : JSON.stringify(n)
}

export function getRowBuilder(names: string[]): RowBuilder {
  const key =
    names.length === 1
      ? '1:' + names[0]
      : `${names.length}:${names.map((n) => `${n.length}:${n}`).join('\0')}`
  let fn = builderCache.get(key)
  if (!fn) {
    if (checkEval() && names.length <= 64) {
      fn = new Function(
        'v',
        `return {${names.map((n, i) => `${propKey(n)}:v[${i}]`).join(',')}};`,
      ) as RowBuilder
    } else {
      const cols = names.slice()
      fn = (v: any[]) => {
        const obj: Record<string, any> = {}
        for (let i = 0; i < cols.length; i++) {
          const k = cols[i]
          if (k === '__proto__')
            Object.defineProperty(obj, k, {
              value: v[i],
              writable: true,
              enumerable: true,
              configurable: true,
            })
          else obj[k] = v[i]
        }
        return obj
      }
    }
    if (builderCache.size >= 512) builderCache.clear()
    builderCache.set(key, fn)
  }
  return fn
}
