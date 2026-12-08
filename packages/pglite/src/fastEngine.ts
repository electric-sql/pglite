import { DatabaseError } from '@electric-sql/pg-protocol/messages'
import {
  parsers as defaultParsers,
  serializers as defaultSerializers,
  type Parser,
  type Serializer,
} from './types.js'
import type { QueryOptions, Results } from './interface.js'
import {
  encodeParseDescribeSync,
  encodeBindExecuteDirectSync,
  encodePipelineBatchSync,
  encodeCloseStmtSync,
  createCollector,
  resetCollector,
  feedWireBytes,
  releaseLargeWireBuffers,
  getRowBuilder,
  COL_TEXT,
  COL_INT2_BIN,
  COL_INT4_BIN,
  COL_INT8_BIN,
  COL_FLOAT8_BIN,
  COL_BOOL_BIN,
  COL_BYTEA_BIN,
  COL_OID_BIN,
  COL_CUSTOM,
  type DirectResultCollector,
  type FastField,
  type PipelineEncodeItem,
  type RowBuilder,
} from './wireProtocol.js'

const READ_ONLY_RE = /^\s*(?:SELECT|WITH|VALUES|TABLE|SHOW)\b/i
const WRITE_IN_CTE_RE =
  /\b(?:INSERT|UPDATE|DELETE|MERGE|FOR\s+(?:NO\s+KEY\s+)?(?:UPDATE|KEY\s+SHARE|SHARE))\b/i
const DDL_RE =
  /^\s*(?:CREATE|DROP|ALTER|TRUNCATE|VACUUM|REINDEX|CLUSTER|GRANT|REVOKE|SET|RESET|DISCARD|LISTEN|UNLISTEN|LOAD|PREPARE|DEALLOCATE|COMMENT|SECURITY|REFRESH)\b/i
const SIMPLE_PG_INSERT_RE =
  /^(\s*INSERT\s+INTO\s+[\w".]+\s*(?:\([^)]+\)\s*)?VALUES\s*)\(\s*(\$\d+(?:\s*,\s*\$\d+)*)\s*\)\s*;?\s*$/i
const TRIGGER_OR_RULE_RE =
  /\bCREATE\s+(?:OR\s+REPLACE\s+)?(?:CONSTRAINT\s+)?(?:TRIGGER|RULE)\b/i

const EMPTY_ROWS: any[] = Object.freeze([]) as any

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

export interface PreparedStmt {
  name: string
  sql: string
  paramSerializers: (Serializer | undefined)[]
  paramBinOk: Uint8Array | null
  fields: FastField[]
  colParsers: (Parser | undefined)[]
  colKinds: Uint8Array | null
  resultFormatCodes: Uint8Array | null
  rowBuilder: RowBuilder | null
  rowBuf: any[]
  isReadOnly: boolean
  isDDL: boolean
  staticBindExecMsg: Uint8Array | null
}

export interface FastWireRunner {
  runWireSync(message: Uint8Array, onData: (bytes: Uint8Array) => number): void
  serializers: Record<number | string, Serializer>
  parsers: Record<number | string, Parser>
  onNotification: (channel: string, payload: string) => void
  onWrite?: () => void
  onDDL?: () => void
}

let globalStmtId = 0

export class FastQueryCache {
  stmts = new Map<string, PreparedStmt>()
  collector: DirectResultCollector
  coalesceSafe = true
  private runner: FastWireRunner
  private onFeed: (bytes: Uint8Array) => number

  constructor(runner: FastWireRunner) {
    this.runner = runner
    this.collector = createCollector(runner.parsers)
    this.onFeed = (bytes: Uint8Array) => feedWireBytes(this.collector, bytes)
  }

  disableCoalesce(): void {
    this.coalesceSafe = false
  }

  invalidateAll(closeInPg = false): void {
    if (closeInPg && this.stmts.size > 0) {
      for (const stmt of this.stmts.values()) {
        try {
          this.runner.runWireSync(
            encodeCloseStmtSync(stmt.name),
            (b) => b.length,
          )
        } catch {
          // ignore
        }
      }
    }
    this.stmts.clear()
  }

  prepare(sql: string): PreparedStmt {
    let stmt = this.stmts.get(sql)
    if (stmt) return stmt

    if (this.stmts.size >= 160) {
      const oldKey = this.stmts.keys().next().value!
      const oldStmt = this.stmts.get(oldKey)!
      this.stmts.delete(oldKey)
      try {
        this.runner.runWireSync(
          encodeCloseStmtSync(oldStmt.name),
          (b) => b.length,
        )
      } catch {
        // ignore
      }
    }

    const name = '_p' + ++globalStmtId
    const c = this.collector
    resetCollector(
      c,
      null,
      null,
      null,
      null,
      'object',
      this.runner.parsers,
      undefined,
      this.runner.onNotification,
    )

    this.runner.runWireSync(encodeParseDescribeSync(name, sql), this.onFeed)
    if (c.error) throw c.error

    const paramOids = c.paramOids ?? []
    const serializers = this.runner.serializers
    const paramSerializers = new Array<Serializer | undefined>(paramOids.length)
    let paramBinOk: Uint8Array | null = null
    for (let i = 0; i < paramOids.length; i++) {
      const oid = paramOids[i]
      const ser = serializers[oid]
      paramSerializers[i] = ser
      if (ser === defaultSerializers[oid]) {
        const kind =
          oid === 23
            ? 2
            : oid === 21
              ? 1
              : oid === 701
                ? 5
                : oid === 16
                  ? 6
                  : oid === 17
                    ? 7
                    : 0
        if (kind) {
          ;(paramBinOk ??= new Uint8Array(paramOids.length))[i] = kind
        }
      }
    }

    const fields = c.fields ?? []
    const colParsers = c.colParsers ?? []
    const nc = fields.length
    const colKinds = nc > 0 ? new Uint8Array(nc) : null
    let resultFormatCodes: Uint8Array | null = null
    for (let i = 0; i < nc; i++) {
      const oid = fields[i].dataTypeID
      const parser = colParsers[i]
      if (!parser || oid === 25 || oid === 1043 || oid === 1042) {
        colKinds![i] = COL_TEXT
      } else if (parser === defaultParsers[oid]) {
        const kind =
          oid === 23
            ? COL_INT4_BIN
            : oid === 701
              ? COL_FLOAT8_BIN
              : oid === 20
                ? COL_INT8_BIN
                : oid === 21
                  ? COL_INT2_BIN
                  : oid === 16
                    ? COL_BOOL_BIN
                    : oid === 17
                      ? COL_BYTEA_BIN
                      : oid === 26
                        ? COL_OID_BIN
                        : COL_CUSTOM
        colKinds![i] = kind
        if (kind !== COL_CUSTOM) {
          ;(resultFormatCodes ??= new Uint8Array(nc))[i] = 1
        }
      } else {
        colKinds![i] = COL_CUSTOM
      }
    }

    const cleanSql = stripLeadingSqlComments(sql)
    const isDDL = DDL_RE.test(cleanSql)
    if (isDDL && TRIGGER_OR_RULE_RE.test(cleanSql)) {
      this.disableCoalesce()
    }
    const isReadOnly =
      !isDDL && READ_ONLY_RE.test(cleanSql) && !WRITE_IN_CTE_RE.test(cleanSql)

    stmt = {
      name,
      sql,
      paramSerializers,
      paramBinOk,
      fields,
      colParsers,
      colKinds,
      resultFormatCodes,
      rowBuilder: nc > 0 ? getRowBuilder(fields.map((f) => f.name)) : null,
      rowBuf: nc > 0 ? new Array(nc) : [],
      isReadOnly,
      isDDL,
      staticBindExecMsg:
        paramOids.length === 0
          ? encodeBindExecuteDirectSync(
              name,
              EMPTY_ROWS,
              paramSerializers,
              null,
              resultFormatCodes,
            ).slice()
          : null,
    }
    if (sql.length <= 16384) this.stmts.set(sql, stmt)
    return stmt
  }

  execute<T>(
    sql: string,
    params: any[],
    options: QueryOptions | undefined,
    inTransaction: boolean,
  ): Results<T> {
    const isObjMode = !options || options.rowMode !== 'array'
    const isEphemeral = sql.length > 16384
    const stmt = this.stmts.get(sql) ?? this.prepare(sql)

    try {
      return this.execStmt<T>(
        stmt,
        params,
        isObjMode,
        inTransaction,
        !isEphemeral,
      )
    } finally {
      if (isEphemeral) {
        try {
          this.runner.runWireSync(
            encodeCloseStmtSync(stmt.name),
            (b) => b.length,
          )
        } catch {
          // ignore
        }
      }
      releaseLargeWireBuffers(this.collector)
    }
  }

  executePipeline(
    entries: Array<{
      sql: string
      params: any[]
      options?: QueryOptions
    }>,
  ): Array<{ ok: true; res: Results<any> } | { ok: false; err: any }> {
    const total = entries.length
    const outcomes = new Array<
      { ok: true; res: Results<any> } | { ok: false; err: any }
    >(total)
    if (total === 0) return outcomes

    if (total >= 4 && this.coalesceSafe) {
      const firstSql = entries[0].sql
      const arity = entries[0].params.length
      if (
        arity > 0 &&
        arity <= 16 &&
        !entries[0].options &&
        !/\bRETURNING\b/i.test(firstSql) &&
        entries.every(
          (e) => e.sql === firstSql && e.params.length === arity && !e.options,
        )
      ) {
        const m = SIMPLE_PG_INSERT_RE.exec(firstSql)
        const ph = m ? m[2].split(',') : null
        if (
          m &&
          ph!.length === arity &&
          ph!.every((p, i) => p.trim() === '$' + (i + 1))
        ) {
          const maxChunk = Math.min(256, Math.max(4, (2000 / arity) | 0))
          let offset = 0
          let ok = true
          while (offset < total) {
            const count = Math.min(maxChunk, total - offset)
            let multiSql = m[1]
            const flat = new Array(count * arity)
            let pNum = 1
            for (let r = 0; r < count; r++) {
              if (r > 0) multiSql += ','
              multiSql += '('
              const rp = entries[offset + r].params
              for (let c = 0; c < arity; c++) {
                if (c > 0) multiSql += ','
                multiSql += '$' + pNum++
                flat[r * arity + c] = rp[c]
              }
              multiSql += ')'
            }
            try {
              const res = this.execute(multiSql, flat, undefined, false)
              const aff = (res.affectedRows ?? 0) > 0 ? 1 : 0
              for (let r = 0; r < count; r++) {
                outcomes[offset + r] = {
                  ok: true,
                  res: {
                    rows: [],
                    fields: [],
                    affectedRows: aff,
                    command: 'INSERT',
                    rowCount: aff,
                  },
                }
              }
              offset += count
            } catch {
              ok = false
              break
            }
          }
          if (ok) return outcomes
          return this.runSeqFallback(entries, offset, outcomes)
        }
      }
    }

    const stmts = new Array<PreparedStmt>(total)
    const encodeItems = new Array<PipelineEncodeItem>(total)
    for (let i = 0; i < total; i++) {
      const e = entries[i]
      let stmt = this.stmts.get(e.sql)
      if (!stmt) {
        try {
          stmt = this.prepare(e.sql)
        } catch (err) {
          if (i > 0) {
            const prefix = this.executePipeline(entries.slice(0, i))
            for (let k = 0; k < i; k++) outcomes[k] = prefix[k]
          }
          outcomes[i] = { ok: false, err }
          return this.runSeqFallback(entries, i + 1, outcomes)
        }
      }
      if (stmt.isDDL) return this.runSeqFallback(entries, 0, outcomes)
      stmts[i] = stmt
      encodeItems[i] = {
        name: stmt.name,
        params: e.params,
        paramSerializers: stmt.paramSerializers,
        paramBinOk: stmt.paramBinOk,
        resultFormatCodes: stmt.resultFormatCodes,
        staticBindExecMsg: stmt.staticBindExecMsg,
      }
    }

    const col = this.collector
    let idx = 0
    const retryIdx: number[] = []
    const bindSlot = (k: number) => {
      const s = stmts[k]
      const e = entries[k]
      resetCollector(
        col,
        s.fields,
        s.colParsers,
        s.rowBuilder,
        s.rowBuf,
        !e.options || e.options.rowMode !== 'array' ? 'object' : 'array',
        this.runner.parsers,
        undefined,
        this.runner.onNotification,
        s.colKinds,
        onSlotEnd,
      )
    }
    const onSlotEnd = (c: DirectResultCollector) => {
      const i = idx++
      if (i >= total) return
      if (c.error) {
        const code = c.error.code
        if (code === '26000' || code === '0A000') retryIdx.push(i)
        else outcomes[i] = { ok: false, err: c.error }
      } else {
        const s = stmts[i]
        const res: Results<any> = {
          rows: s.fields.length > 0 ? c.rows : [],
          fields: s.fields.length ? s.fields.slice() : [],
          affectedRows: c.affectedRows,
          command: c.command,
        }
        if (c.rowCount !== undefined) res.rowCount = c.rowCount
        outcomes[i] = { ok: true, res }
        if (!s.isReadOnly) this.runner.onWrite?.()
      }
      if (idx < total) bindSlot(idx)
    }
    bindSlot(0)
    try {
      this.runner.runWireSync(encodePipelineBatchSync(encodeItems), this.onFeed)
    } finally {
      col.onEnd = undefined
      col.rows = EMPTY_ROWS
      releaseLargeWireBuffers(col)
    }

    for (let k = 0; k < retryIdx.length; k++) {
      const i = retryIdx[k]
      const e = entries[i]
      this.stmts.delete(e.sql)
      try {
        outcomes[i] = {
          ok: true,
          res: this.execute(e.sql, e.params, e.options, false),
        }
      } catch (err) {
        outcomes[i] = { ok: false, err }
      }
    }
    return outcomes
  }

  private runSeqFallback(
    entries: Array<{
      sql: string
      params: any[]
      options?: QueryOptions
    }>,
    from: number,
    outcomes: Array<{ ok: true; res: Results<any> } | { ok: false; err: any }>,
  ) {
    for (let i = from; i < entries.length; i++) {
      try {
        outcomes[i] = {
          ok: true,
          res: this.execute(
            entries[i].sql,
            entries[i].params,
            entries[i].options,
            false,
          ),
        }
      } catch (err) {
        outcomes[i] = { ok: false, err }
      }
    }
    return outcomes
  }

  private execStmt<T>(
    stmt: PreparedStmt,
    params: any[],
    isObjMode: boolean,
    inTransaction: boolean,
    allowRetry: boolean,
  ): Results<T> {
    const n = params.length
    const c = this.collector
    resetCollector(
      c,
      stmt.fields,
      stmt.colParsers,
      stmt.rowBuilder,
      stmt.rowBuf,
      isObjMode ? 'object' : 'array',
      this.runner.parsers,
      undefined,
      this.runner.onNotification,
      stmt.colKinds,
    )

    const msg =
      n === 0 && stmt.staticBindExecMsg
        ? stmt.staticBindExecMsg
        : encodeBindExecuteDirectSync(
            stmt.name,
            params,
            stmt.paramSerializers,
            stmt.paramBinOk,
            stmt.resultFormatCodes,
          )
    this.runner.runWireSync(msg, this.onFeed)

    const rows = c.rows
    const affectedRows = c.affectedRows
    const command = c.command
    const rowCount = c.rowCount
    const err = c.error
    c.rows = EMPTY_ROWS

    if (err) {
      const code = (err as DatabaseError).code
      if (
        allowRetry &&
        !inTransaction &&
        (code === '26000' || code === '0A000')
      ) {
        this.stmts.delete(stmt.sql)
        return this.execStmt<T>(
          this.prepare(stmt.sql),
          params,
          isObjMode,
          inTransaction,
          false,
        )
      }
      throw err
    }

    const res: Results<T> = {
      rows: stmt.fields.length > 0 ? rows : [],
      fields: stmt.fields.length ? stmt.fields.slice() : [],
      affectedRows,
      command,
    }
    if (rowCount !== undefined) res.rowCount = rowCount

    if (stmt.isDDL) {
      this.invalidateAll(false)
      this.runner.onDDL?.()
    } else if (!stmt.isReadOnly) {
      this.runner.onWrite?.()
    }
    return res
  }
}

export { TRIGGER_OR_RULE_RE }
