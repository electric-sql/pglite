import type { QueryOptions, Results } from './interface.js'

const READ_ONLY_RE = /^\s*(?:SELECT|WITH|VALUES|TABLE|SHOW)\b/i
const HAS_FROM_RE = /\bFROM\b/i
const WRITE_IN_CTE_RE =
  /\b(?:INSERT|UPDATE|DELETE|MERGE|FOR\s+(?:NO\s+KEY\s+)?(?:UPDATE|KEY\s+SHARE|SHARE))\b/i
const WRITE_TBL_RE =
  /^\s*(?:INSERT\s+INTO|UPDATE(?:\s+ONLY)?|DELETE\s+FROM(?:\s+ONLY)?|TRUNCATE(?:\s+TABLE)?(?:\s+ONLY)?)\s+(?:(?:"\w+"|\w+)\.)?(?:"(\w+)"|(\w+))(?=\s|;|\(|$)/i
const DDL_RE =
  /^\s*(?:CREATE|DROP|ALTER|TRUNCATE|VACUUM|REINDEX|CLUSTER|GRANT|REVOKE|SET|RESET|DISCARD|LISTEN|UNLISTEN|LOAD|PREPARE|DEALLOCATE|COMMENT|SECURITY|REFRESH|DO)\b/i
const DDL_ANY_RE =
  /\b(?:CREATE|DROP|ALTER|TRUNCATE|VACUUM|REINDEX|SET|RESET|DISCARD|set_config)\b|(?:^|;)\s*DO\b/i
const SESSION_MUTATING_RE = /\bset_config\b/i
const WRITE_FUNC_OR_INTO_RE =
  /\b(?:(?:next|set)val|lo_(?:create|creat|open|write|unlink|import|from_bytea|put|truncate|truncate64)|setseed|pg_(?:try_)?advisory_(?:lock|unlock)\w*|INTO)\b/i
const VOLATILE_RE =
  /\b(?:random(?:_normal)?|setseed|now|(?:clock|statement|transaction)_timestamp|timeofday|current_(?:timestamp|date|time|setting|schemas?|user|role)|session_user|local(?:time|timestamp)|age|(?:next|curr|last|set)val|txid_current(?:_if_assigned)?|pg_current_(?:xact_id(?:_if_assigned)?|wal_|snapshot)|pg_last_wal_|gen_random_uuid|uuid_generate|uuidv[47]|pg_(?:sleep|notify|prepared_statements|(?:try_)?advisory_(?:lock|unlock)\w*)|lo_|set_config)\b/i
const FUNC_CALL_RE = /[a-zA-Z_]\w*\s*\(/
const MULTI_TABLE_OR_COMPLEX_RE =
  /\b(?:JOIN|UNION|INTERSECT|EXCEPT|WITH|LATERAL|VALUES)\b|\(\s*(?:\/\*[\s\S]*?\*\/\s*|--[^\n]*\n\s*)*SELECT\b/i
const SINGLE_TABLE_SELECT_RE =
  /^\s*SELECT\b[\s\S]*?\bFROM\s+(?:(?:"?public"?\.)?"?([a-zA-Z_]\w*)"?)(?:\s+(?:AS\s+)?[a-zA-Z_]\w*)?(?=\s+(?:WHERE|ORDER|GROUP|HAVING|LIMIT|OFFSET|FETCH|FOR)\b|\s*;?\s*$)/i
const VIEW_OR_TRIGGER_OR_FK_RE =
  /\b(?:CREATE\s+(?:OR\s+REPLACE\s+)?(?:(?:TEMP(?:ORARY)?|MATERIALIZED)\s+)?(?:VIEW|CONSTRAINT\s+TRIGGER|TRIGGER|FUNCTION|PROCEDURE|RULE)|INHERITS\b|PARTITION\s+OF\b|REFERENCES\b|ON\s+(?:DELETE|UPDATE)\s+(?:CASCADE|SET\s+(?:NULL|DEFAULT)))\b/i

const VALID_IDENT = /^[A-Za-z_$][A-Za-z0-9_$]*$/
type RowsCloner = (rows: Record<string, any>[]) => Record<string, any>[]
const clonerCache = new Map<string, RowsCloner>()
let evalSupported: boolean | null = null
let evalDisabled = false

export function setCacheEvalDisabled(disabled: boolean): void {
  if (disabled && !evalDisabled) clonerCache.clear()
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

function getRowsCloner(names: string[]): RowsCloner {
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

function stripLeadingSqlComments(sql: string): string {
  let i = 0
  const len = sql.length
  while (i < len) {
    const c = sql.charCodeAt(i)
    if (c <= 32) i++
    else if (c === 45 && sql.charCodeAt(i + 1) === 45) {
      const nl = sql.indexOf('\n', i + 2)
      if (nl === -1) return ''
      i = nl + 1
    } else if (c === 47 && sql.charCodeAt(i + 1) === 42) {
      const end = sql.indexOf('*/', i + 2)
      if (end === -1) return ''
      i = end + 2
    } else break
  }
  return i === 0 ? sql : sql.slice(i)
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

interface CacheMeta {
  isDDL: boolean
  isReadOnly: boolean
  isCacheable: boolean
  isTableFree: boolean
  readTable: string | null
  writeTable: string | null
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

function hasObjectValue(rows: any[]): boolean {
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i]
    for (const k in r) {
      const v = r[k]
      if (v !== null && typeof v === 'object') return true
    }
  }
  return false
}

function cloneValue(v: any): any {
  if (v === null || typeof v !== 'object') return v
  if (v instanceof Date) return new Date(v.getTime())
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

function cloneResults<T>(meta: CacheMeta, src: Results<any>): Results<T> {
  const srcRows = src.rows
  const rows =
    srcRows.length === 0
      ? []
      : meta.hasObjects
        ? cloneRowsDeep(srcRows)
        : meta.rowsCloner
          ? meta.rowsCloner(srcRows)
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

export class QueryResultCache {
  private entries = new Map<string, CacheMeta>()
  private writeEpoch = 1
  private globalWriteEpoch = 1
  private tableWriteEpochs = new Map<string, number>()
  private perTableEpochsSafe = true

  getWriteEpoch(): number {
    return this.writeEpoch
  }

  disablePerTableEpochs(): void {
    if (!this.perTableEpochsSafe) return
    this.perTableEpochsSafe = false
    this.globalWriteEpoch = ++this.writeEpoch
    this.tableWriteEpochs.clear()
  }

  private getReadEpoch(m: CacheMeta): number {
    if (m.isTableFree) return 0
    if (this.perTableEpochsSafe && m.readTable !== null) {
      return this.tableWriteEpochs.get(m.readTable) ?? this.globalWriteEpoch
    }
    return this.writeEpoch
  }

  private classify(sql: string): CacheMeta {
    let meta = this.entries.get(sql)
    if (meta) return meta
    const cleanSql = stripLeadingSqlComments(sql)
    const isDoBlock = /^\s*DO\b/i.test(cleanSql)
    const isDDL = DDL_RE.test(cleanSql) || SESSION_MUTATING_RE.test(cleanSql)
    if (isDoBlock || (isDDL && VIEW_OR_TRIGGER_OR_FK_RE.test(cleanSql))) {
      this.disablePerTableEpochs()
    }
    const isReadOnly =
      !isDDL &&
      READ_ONLY_RE.test(cleanSql) &&
      !WRITE_IN_CTE_RE.test(cleanSql) &&
      !WRITE_FUNC_OR_INTO_RE.test(cleanSql) &&
      (this.perTableEpochsSafe || !FUNC_CALL_RE.test(cleanSql))
    const isCacheable = isReadOnly && !VOLATILE_RE.test(cleanSql)
    const isTableFree =
      isCacheable && !HAS_FROM_RE.test(cleanSql) && !FUNC_CALL_RE.test(cleanSql)
    let readTable: string | null = null
    if (
      isCacheable &&
      !isTableFree &&
      !MULTI_TABLE_OR_COMPLEX_RE.test(cleanSql)
    ) {
      const rm = SINGLE_TABLE_SELECT_RE.exec(cleanSql)
      if (rm) readTable = rm[1].toLowerCase()
    }
    const wm = !isReadOnly ? WRITE_TBL_RE.exec(cleanSql) : null
    const writeTableName = wm ? (wm[1] ?? wm[2]) : null
    meta = {
      isDDL,
      isReadOnly,
      isCacheable,
      isTableFree,
      readTable,
      writeTable: writeTableName ? writeTableName.toLowerCase() : null,
      rowsCloner: null,
      hasObjects: false,
      cachedEpoch: -1,
      paramEpoch: -1,
    }
    if (sql.length <= 4096) {
      if (this.entries.size >= 160) {
        this.entries.delete(this.entries.keys().next().value!)
      }
      this.entries.set(sql, meta)
    }
    return meta
  }

  get<T>(
    sql: string,
    params: any[],
    options?: QueryOptions,
  ): Results<T> | undefined {
    if (!isCacheableOptions(options)) return undefined
    const meta = this.entries.get(sql)
    if (!meta || !meta.isCacheable) return undefined
    const curEpoch = this.getReadEpoch(meta)
    if (params.length === 0) {
      if (
        meta.cachedRes &&
        (meta.isTableFree || meta.cachedEpoch === curEpoch)
      ) {
        return cloneResults<T>(meta, meta.cachedRes)
      }
      return undefined
    }
    if (!meta.isTableFree && meta.paramEpoch !== curEpoch) {
      meta.paramCache?.clear()
      meta.paramEpoch = curEpoch
    }
    const pk = buildParamKey(params)
    const hit = pk !== null ? meta.paramCache?.get(pk) : undefined
    return hit !== undefined ? cloneResults<T>(meta, hit) : undefined
  }

  afterQuery<T>(
    sql: string,
    params: any[],
    res: Results<T>,
    options?: QueryOptions,
  ): Results<T> {
    const meta = this.classify(sql)
    if (meta.isDDL) {
      this.clear()
      return res
    }
    if (!meta.isReadOnly) {
      this.bumpWrite(meta.writeTable)
      return res
    }
    if (
      !meta.isCacheable ||
      !isCacheableOptions(options) ||
      res.fields.length === 0 ||
      sql.length > 4096 ||
      res.rows.length > 5000 ||
      res.fields.some((f) => f.dataTypeID === 17)
    ) {
      return res
    }
    const curEpoch = this.getReadEpoch(meta)
    if (!meta.hasObjects && res.rows.length > 0 && hasObjectValue(res.rows)) {
      meta.hasObjects = true
    }
    if (!meta.hasObjects && meta.rowsCloner === null && res.rows.length > 0) {
      meta.rowsCloner = getRowsCloner(res.fields.map((f) => f.name))
    }
    if (params.length === 0) {
      meta.cachedRes = res
      meta.cachedEpoch = curEpoch
      return cloneResults<T>(meta, res)
    }
    const pk = buildParamKey(params)
    if (pk !== null) {
      const pm = (meta.paramCache ??= new Map())
      if (!meta.isTableFree && meta.paramEpoch !== curEpoch) {
        pm.clear()
        meta.paramEpoch = curEpoch
      }
      if (pm.size >= 128) pm.delete(pm.keys().next().value!)
      pm.set(pk, res)
      meta.paramEpoch = curEpoch
      return cloneResults<T>(meta, res)
    }
    return res
  }

  onExec(sql: string): void {
    if (VIEW_OR_TRIGGER_OR_FK_RE.test(sql) || /(?:^|;)\s*DO\b/i.test(sql)) {
      this.disablePerTableEpochs()
    }
    if (DDL_ANY_RE.test(sql)) {
      this.clear()
    } else {
      this.bumpWrite(null)
    }
  }

  bumpWrite(table?: string | null): void {
    this.writeEpoch++
    if (table && this.perTableEpochsSafe) {
      this.tableWriteEpochs.set(table, this.writeEpoch)
    } else {
      this.globalWriteEpoch = this.writeEpoch
      this.tableWriteEpochs.clear()
    }
  }

  clear(): void {
    this.entries.clear()
    this.writeEpoch++
    this.globalWriteEpoch = this.writeEpoch
    this.tableWriteEpochs.clear()
  }
}
