/**
 * Formats PGlite results the way psql prints them, for the hero terminal:
 * an aligned table with centered headers, numbers right-aligned, a row
 * count, or the command tag for statements without rows.
 */

interface Field {
  dataTypeID: number;
  name: string;
}

export interface QueryResult {
  affectedRows?: number;
  fields: Field[];
  rows: unknown[];
}

/** Postgres type ids psql right-aligns: int2, int4, int8, oid, float4, float8, numeric. */
const NUMERIC_TYPES = new Set([20, 21, 23, 26, 700, 701, 1700]);

const formatValue = (value: unknown): string => {
  if (value === null || value === undefined) {
    return "";
  }
  if (typeof value === "boolean") {
    return value ? "t" : "f";
  }
  if (value instanceof Date) {
    return value.toISOString().replace("T", " ").replace("Z", "+00");
  }
  if (value instanceof Uint8Array) {
    return `\\x${Array.from(value, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
  }
  if (typeof value === "object") {
    return JSON.stringify(value);
  }
  return String(value);
};

const center = (text: string, width: number) => {
  const left = Math.floor((width - text.length) / 2);
  return `${" ".repeat(left)}${text}`.padEnd(width);
};

const table = ({ fields, rows }: QueryResult) => {
  const cells = rows.map((row) =>
    fields.map((field) =>
      formatValue((row as Record<string, unknown>)[field.name])
    )
  );
  const widths = fields.map((field, column) =>
    Math.max(field.name.length, ...cells.map((row) => row[column]?.length ?? 0))
  );
  const header = fields
    .map((field, column) => ` ${center(field.name, widths[column] ?? 0)} `)
    .join("|");
  const rule = widths.map((width) => "-".repeat(width + 2)).join("+");
  const lines = cells.map((row) =>
    row
      .map((cell, column) => {
        const width = widths[column] ?? 0;
        const numeric = NUMERIC_TYPES.has(fields[column]?.dataTypeID ?? 0);
        return ` ${numeric ? cell.padStart(width) : cell.padEnd(width)} `;
      })
      .join("|")
  );
  const count = rows.length === 1 ? "(1 row)" : `(${rows.length} rows)`;
  return [header, rule, ...lines, count]
    .map((line) => line.trimEnd())
    .join("\n");
};

const COMMAND = /^\s*(?<first>\w+)(?:\s+(?<second>\w+))?/u;
const TWO_WORD_COMMANDS = new Set(["ALTER", "CREATE", "DROP"]);

/** psql's command tag, rebuilt from the statement, since PGlite doesn't return it. */
const commandTag = (sql: string, affectedRows: number) => {
  const match = sql.match(COMMAND);
  const first = match?.groups?.first?.toUpperCase() ?? "";
  const second = match?.groups?.second?.toUpperCase();
  if (first === "INSERT") {
    return `INSERT 0 ${affectedRows}`;
  }
  if (["DELETE", "MERGE", "UPDATE"].includes(first)) {
    return `${first} ${affectedRows}`;
  }
  if (TWO_WORD_COMMANDS.has(first) && second) {
    return `${first} ${second}`;
  }
  return first;
};

/** Splits a script into statements, keeping quoted text and dollar quotes intact. */
export const splitStatements = (script: string): string[] => {
  const statements: string[] = [];
  let current = "";
  let quote: string | null = null;
  for (let index = 0; index < script.length; index += 1) {
    const char = script[index] ?? "";
    if (quote) {
      current += char;
      if (script.startsWith(quote, index)) {
        current += script.slice(index + 1, index + quote.length);
        index += quote.length - 1;
        quote = null;
      }
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      current += char;
      continue;
    }
    const dollar = script.slice(index).match(/^\$\w*\$/u)?.[0];
    if (dollar) {
      quote = dollar;
      current += dollar;
      index += dollar.length - 1;
      continue;
    }
    if (char === ";") {
      if (current.trim()) {
        statements.push(`${current.trim()};`);
      }
      current = "";
      continue;
    }
    current += char;
  }
  if (current.trim()) {
    statements.push(current.trim());
  }
  return statements;
};

/** What psql prints for one statement and its result. */
export const formatResult = (sql: string, result: QueryResult) =>
  result.fields.length > 0
    ? table(result)
    : commandTag(sql, result.affectedRows ?? 0);
