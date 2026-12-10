import type { QueryOptions, Results } from './interface.js'

const VALID_IDENT = /^[A-Za-z_$][A-Za-z0-9_$]*$/
type RowsCloner = (rows: Record<string, any>[]) => Record<string, any>[]
const clonerCache = new Map<string, RowsCloner>()
let evalSupported: boolean | null = null

function checkEval(): boolean {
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

function propGet(n: string): string {
  return n !== '__proto__' && VALID_IDENT.test(n)
    ? 'r.' + n
    : 'r[' + JSON.stringify(n) + ']'
}

function setProp(obj: Record<string, any>, k: string, value: any): void {
  if (k === '__proto__')
    Object.defineProperty(obj, k, {
      value,
      writable: true,
      enumerable: true,
      configurable: true,
    })
  else obj[k] = value
}

function getRowsCloner(names: string[], disableEval: boolean): RowsCloner {
  if (disableEval) {
    const cols = names.slice()
    return (src: Record<string, any>[]) =>
      src.map((r) => {
        const obj: Record<string, any> = {}
        for (let i = 0; i < cols.length; i++) setProp(obj, cols[i], r[cols[i]])
        return obj
      })
  }
  const key =
    names.length === 1
      ? '1:' + names[0]
      : `${names.length}:${names.map((n) => `${n.length}:${n}`).join('\0')}`
  let fn = clonerCache.get(key)
  if (!fn) {
    if (checkEval() && names.length <= 64) {
      const lit = `{${names.map((n) => `${propKey(n)}:${propGet(n)}`).join(',')}}`
      fn = new Function(
        'src',
        `const n=src.length,a=new Array(n);for(let i=0;i<n;i++){const r=src[i];a[i]=${lit};}return a;`,
      ) as RowsCloner
    } else {
      const cols = names.slice()
      fn = (src: Record<string, any>[]) =>
        src.map((r) => {
          const obj: Record<string, any> = {}
          for (let i = 0; i < cols.length; i++)
            setProp(obj, cols[i], r[cols[i]])
          return obj
        })
    }
    if (clonerCache.size >= 512) clonerCache.clear()
    clonerCache.set(key, fn)
  }
  return fn
}

function buildParamKey(params: any[]): string | number | null {
  const n = params.length
  if (n === 1) {
    const p0 = params[0]
    if (typeof p0 === 'number') return p0
    if (typeof p0 === 'string' && p0.charCodeAt(0) !== 0) return p0
    if (p0 === null || p0 === undefined) return '\0N'
    if (typeof p0 === 'boolean') return p0 ? '\0T' : '\0F'
    return null
  }
  let k = '\0' + n
  for (let i = 0; i < n; i++) {
    const v = params[i]
    if (typeof v === 'number') k += '\x01n' + v
    else if (typeof v === 'string') k += '\x01s' + v.length + ':' + v
    else if (v === null || v === undefined) k += '\x01N'
    else if (typeof v === 'boolean') k += v ? '\x01T' : '\x01F'
    else return null
  }
  return k
}

interface CacheEntry {
  rowsCloner: RowsCloner | null
  hasObjects: boolean
  cachedRes?: Results<any>
  cachedEpoch: number
  paramCache?: Map<string | number, Results<any>>
  paramEpoch: number
}

function isCacheableOptions(options?: QueryOptions): boolean {
  if (!options) return true
  return !(
    options.rowMode === 'array' ||
    options.blob ||
    options.parsers ||
    options.serializers ||
    options.onNotice ||
    options.paramTypes
  )
}

function isSupportedObject(v: any): boolean {
  if (v === null || typeof v !== 'object') return true
  if (v instanceof Date || v instanceof RegExp || ArrayBuffer.isView(v)) {
    return true
  }
  if (Array.isArray(v)) {
    for (let i = 0; i < v.length; i++) {
      if (!isSupportedObject(v[i])) return false
    }
    return true
  }
  if (v instanceof Map) {
    for (const [mk, mv] of v) {
      if (!isSupportedObject(mk) || !isSupportedObject(mv)) return false
    }
    return true
  }
  if (v instanceof Set) {
    for (const sv of v) {
      if (!isSupportedObject(sv)) return false
    }
    return true
  }
  const proto = Object.getPrototypeOf(v)
  if (proto !== Object.prototype && proto !== null) return false
  for (const k in v) {
    if (
      Object.prototype.hasOwnProperty.call(v, k) &&
      !isSupportedObject(v[k])
    ) {
      return false
    }
  }
  return true
}

/**
 * Inspects row values:
 * - 0: primitives only (fast flat cloner)
 * - 1: contains supported mutable objects (deep cloner)
 * - 2: contains unsupported class/host object (skip caching)
 */
function inspectRows(rows: any[]): 0 | 1 | 2 {
  let hasObj = false
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i]
    for (const k in r) {
      const v = r[k]
      if (v !== null && typeof v === 'object') {
        if (!isSupportedObject(v)) return 2
        hasObj = true
      }
    }
  }
  return hasObj ? 1 : 0
}

function cloneValue(v: any): any {
  if (v === null || typeof v !== 'object') return v
  if (v instanceof Date) return new Date(v.getTime())
  if (v instanceof RegExp) return new RegExp(v.source, v.flags)
  if (Array.isArray(v)) {
    const len = v.length
    const out = new Array(len)
    for (let i = 0; i < len; i++) out[i] = cloneValue(v[i])
    return out
  }
  if (ArrayBuffer.isView(v)) {
    return new (v.constructor as any)(
      v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength),
    )
  }
  if (v instanceof Map) {
    const out = new Map()
    for (const [mk, mv] of v) out.set(cloneValue(mk), cloneValue(mv))
    return out
  }
  if (v instanceof Set) {
    const out = new Set()
    for (const sv of v) out.add(cloneValue(sv))
    return out
  }
  const out: Record<string, any> = {}
  for (const k in v) {
    if (Object.prototype.hasOwnProperty.call(v, k)) {
      setProp(out, k, cloneValue(v[k]))
    }
  }
  return out
}

function cloneRowsDeep(src: Record<string, any>[]): Record<string, any>[] {
  const n = src.length
  const out = new Array(n)
  for (let i = 0; i < n; i++) {
    out[i] = cloneValue(src[i])
  }
  return out
}

function cloneResults<T>(entry: CacheEntry, src: Results<any>): Results<T> {
  const srcRows = src.rows
  const rows =
    srcRows.length === 0
      ? []
      : entry.hasObjects
        ? cloneRowsDeep(srcRows)
        : entry.rowsCloner
          ? entry.rowsCloner(srcRows)
          : srcRows.map((r) => ({ ...r }))
  const res: Results<T> = {
    rows: rows as T[],
    fields: src.fields.length ? src.fields.slice() : [],
    affectedRows: src.affectedRows,
    command: src.command,
  }
  if (src.rowCount !== undefined) res.rowCount = src.rowCount
  return res
}

export interface WasmCacheHooks {
  getEpoch(): number
  lastQueryCacheable(): boolean
  txState(): number
}

export class QueryResultCache {
  private entries = new Map<string, CacheEntry>()

  constructor(
    private hooks: WasmCacheHooks,
    private disableEval = false,
  ) {}

  getWriteEpoch(): number {
    return this.hooks.getEpoch()
  }

  get<T>(
    sql: string,
    params: any[],
    options?: QueryOptions,
  ): Results<T> | undefined {
    if (!isCacheableOptions(options) || this.hooks.txState() !== 0) {
      return undefined
    }
    const entry = this.entries.get(sql)
    if (!entry) return undefined
    const curEpoch = this.hooks.getEpoch()
    if (params.length === 0) {
      if (entry.cachedRes && entry.cachedEpoch === curEpoch) {
        return cloneResults<T>(entry, entry.cachedRes)
      }
      return undefined
    }
    if (entry.paramEpoch !== curEpoch) {
      entry.paramCache?.clear()
      entry.paramEpoch = curEpoch
    }
    const pk = buildParamKey(params)
    const hit = pk !== null ? entry.paramCache?.get(pk) : undefined
    return hit !== undefined ? cloneResults<T>(entry, hit) : undefined
  }

  afterQuery<T>(
    sql: string,
    params: any[],
    res: Results<T>,
    options?: QueryOptions,
  ): Results<T> {
    if (
      !this.hooks.lastQueryCacheable() ||
      this.hooks.txState() !== 0 ||
      !isCacheableOptions(options) ||
      res.fields.length === 0 ||
      sql.length > 4096 ||
      res.rows.length > 5000 ||
      res.fields.some((f) => f.dataTypeID === 17)
    ) {
      return res
    }
    const rowKind = res.rows.length > 0 ? inspectRows(res.rows) : 0
    if (rowKind === 2) {
      return res
    }
    let entry = this.entries.get(sql)
    if (!entry) {
      entry = {
        rowsCloner: null,
        hasObjects: false,
        cachedEpoch: -1,
        paramEpoch: -1,
      }
      if (this.entries.size >= 160) {
        this.entries.delete(this.entries.keys().next().value!)
      }
      this.entries.set(sql, entry)
    }
    const curEpoch = this.hooks.getEpoch()
    if (rowKind === 1) {
      entry.hasObjects = true
    }
    if (!entry.hasObjects && entry.rowsCloner === null && res.rows.length > 0) {
      entry.rowsCloner = getRowsCloner(
        res.fields.map((f) => f.name),
        this.disableEval,
      )
    }
    if (params.length === 0) {
      entry.cachedRes = res
      entry.cachedEpoch = curEpoch
      return cloneResults<T>(entry, res)
    }
    const pk = buildParamKey(params)
    if (pk !== null) {
      const pm = (entry.paramCache ??= new Map())
      if (entry.paramEpoch !== curEpoch) {
        pm.clear()
        entry.paramEpoch = curEpoch
      }
      if (pm.size >= 128) pm.delete(pm.keys().next().value!)
      pm.set(pk, res)
      entry.paramEpoch = curEpoch
      return cloneResults<T>(entry, res)
    }
    return res
  }

  clear(): void {
    this.entries.clear()
  }
}
