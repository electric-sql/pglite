/**
 * The hero terminal's opening session. The page renders this transcript on
 * the server; in the browser, PGlite runs the same statements for real and
 * the visitor takes over the prompt.
 */
export const HERO_STATEMENTS = [
  "create table todo (id serial primary key, task text, done bool default false);",
  "insert into todo (task) values ('Run Postgres in a tab'), ('Ship it to Neon');",
  "select * from todo;",
] as const;

export interface TranscriptEntry {
  /** What psql would print for the statement. */
  output: string;
  sql: string;
}

/** What the statements print, as psql shows it, for the server render. */
export const HERO_TRANSCRIPT: TranscriptEntry[] = [
  { output: "CREATE TABLE", sql: HERO_STATEMENTS[0] },
  { output: "INSERT 0 2", sql: HERO_STATEMENTS[1] },
  {
    output: [
      " id |         task          | done",
      "----+-----------------------+------",
      "  1 | Run Postgres in a tab | f",
      "  2 | Ship it to Neon       | f",
      "(2 rows)",
    ].join("\n"),
    sql: HERO_STATEMENTS[2],
  },
];

export const HERO_PROMPT = "postgres=#";
