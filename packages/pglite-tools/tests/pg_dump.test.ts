import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { pgDump } from '../dist/pg_dump.js'
import * as fs from 'fs/promises'

describe('pgDump', () => {
  let pg: PGlite
  let dataDirArchive: File | Blob
  beforeEach(async () => {
    if (!dataDirArchive) {
      pg = await PGlite.create()
      dataDirArchive = await pg.dumpDataDir('gzip')
    } else {
      pg = await PGlite.create()
    }
  })
  afterEach(async () => {
    if (!pg.closed) {
      await pg.close()
    }
  })

  it('should dump an empty database', async () => {
    const dump = await pgDump({ pg })

    expect(dump).toBeInstanceOf(File)
    expect(dump.name).toBe('dump.sql')

    const content = await dump.text()
    expect(content).toContain('PostgreSQL database dump')
  })

  it('should dump an empty database multiple times', async () => {
    for (let i = 0; i < 5; i++) {
      const fileName = `dump_${i}.sql`
      const dump = await pgDump({ pg, fileName })

      expect(dump).toBeInstanceOf(File)
      expect(dump.name).toBe(fileName)

      const content = await dump.text()
      expect(content).toContain('PostgreSQL database dump')
    }
  })

  it('should dump a database with tables and data', async () => {
    // Create test tables and insert data
    await pg.exec(`
      CREATE TABLE test1 (
        id SERIAL PRIMARY KEY,
        name TEXT
      );
      INSERT INTO test1 (name) VALUES ('test1-row1');
      
      CREATE TABLE test2 (
        id SERIAL PRIMARY KEY,
        value INTEGER
      );
      INSERT INTO test2 (value) VALUES (42);
    `)

    const dump = await pgDump({ pg })
    const content = await dump.text()

    // Check for table creation
    expect(content).toContain('CREATE TABLE public.test1')
    expect(content).toContain('CREATE TABLE public.test2')

    // Check for data inserts
    expect(content).toContain('INSERT INTO public.test1')
    expect(content).toContain("'test1-row1'")
    expect(content).toContain('INSERT INTO public.test2')
    expect(content).toContain('42')
  })

  it('should respect custom filename', async () => {
    const dump = await pgDump({ pg, fileName: 'custom.sql' })

    expect(dump.name).toBe('custom.sql')
  })

  it('should handle custom pg_dump arguments', async () => {
    await pg.exec(`
      CREATE TABLE test (id SERIAL PRIMARY KEY, name TEXT);
      INSERT INTO test (name) VALUES ('row1');
    `)

    // Use --schema-only to exclude data
    const dump = await pgDump({ pg, args: ['--schema-only'] })
    const content = await dump.text()

    expect(content).toContain('CREATE TABLE public.test')
    expect(content).not.toContain('INSERT INTO public.test')
  })

  it('should be able to restore dumped database', async () => {
    // Create original database
    await pg.exec(`
      CREATE TABLE test (id SERIAL PRIMARY KEY, name TEXT);
      INSERT INTO test (name) VALUES ('row1'), ('row2');
    `)

    const initialSearchPath = (
      await pg.query<{ search_path: string }>('SHOW SEARCH_PATH;')
    ).rows[0].search_path

    // Dump database
    const dump = await pgDump({ pg })
    const dumpContent = await dump.text()

    // Create new database and restore
    const pg2 = await PGlite.create()
    await pg2.exec(dumpContent)

    // after importing, set search path back to the initial one
    await pg2.exec(`SET search_path TO ${initialSearchPath};`)

    // Verify data
    const result = await pg2.query<{ name: string }>(
      'SELECT * FROM test ORDER BY id',
    )
    expect(result.rows).toHaveLength(2)
    expect(result.rows[0].name).toBe('row1')
    expect(result.rows[1].name).toBe('row2')
  })

  it('pg_dump should not change SEARCH_PATH', async () => {
    await pg.exec(`SET SEARCH_PATH = amigo;`)
    const initialSearchPath = await pg.query('SHOW SEARCH_PATH;')

    const dump = await pgDump({ pg })
    await dump.text()

    const finalSearchPath = await pg.query('SHOW SEARCH_PATH;')

    expect(initialSearchPath).toEqual(finalSearchPath)
  })

  it('specify datadir: should dump a database with tables and data', async () => {
    const dataDir = '/tmp/pg_dump_pglite_data_dir'
    await fs.rm(dataDir, { force: true, recursive: true })
    const pg = await PGlite.create({
      dataDir: dataDir,
    })

    // Create test tables and insert data
    await pg.exec(`
      CREATE TABLE test1 (
        id SERIAL PRIMARY KEY,
        name TEXT
      );
      INSERT INTO test1 (name) VALUES ('test1-row1');
      
      CREATE TABLE test2 (
        id SERIAL PRIMARY KEY,
        value INTEGER
      );
      INSERT INTO test2 (value) VALUES (42);
    `)

    const dump = await pgDump({ pg })
    const content = await dump.text()

    // Check for table creation
    expect(content).toContain('CREATE TABLE public.test1')
    expect(content).toContain('CREATE TABLE public.test2')

    // Check for data inserts
    expect(content).toContain('INSERT INTO public.test1')
    expect(content).toContain("'test1-row1'")
    expect(content).toContain('INSERT INTO public.test2')
    expect(content).toContain('42')
  })

  it('param --quote-all-identifiers should work', async () => {
    // Create test tables and insert data
    await pg.exec(`
      CREATE TABLE test1 (
        id SERIAL PRIMARY KEY,
        name TEXT
      );
      INSERT INTO test1 (name) VALUES ('test1-row1');
      
      CREATE TABLE test2 (
        id SERIAL PRIMARY KEY,
        value INTEGER
      );
      INSERT INTO test2 (value) VALUES (42);
    `)

    const dump = await pgDump({ pg, args: ['--quote-all-identifiers'] })
    const content = await dump.text()

    // Check for table creation
    expect(content).toContain('CREATE TABLE "public"."test1"')
    expect(content).toContain('CREATE TABLE "public"."test2"')

    // Check for data inserts
    expect(content).toContain('INSERT INTO "public"."test1"')
    expect(content).toContain("'test1-row1'")
    expect(content).toContain('INSERT INTO "public"."test2"')
    expect(content).toContain('42')
  })

  it('should dump and restore 300 tables whose LOCK TABLE exceeds 8 KiB', async () => {
    const ddl = Array.from(
      { length: 300 },
      (_, i) =>
        `CREATE TABLE a_table_with_a_long_name_${String(i).padStart(4, '0')} (id INT);`,
    ).join('\n')
    await pg.exec(ddl)

    const dump = await pgDump({ pg })
    const content = await dump.text()
    expect(content).toContain(
      'CREATE TABLE public.a_table_with_a_long_name_0000',
    )
    expect(content).toContain(
      'CREATE TABLE public.a_table_with_a_long_name_0299',
    )

    const pg2 = await PGlite.create()
    try {
      await pg2.exec(content)
      const res = await pg2.query<{ count: string }>(
        `SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public'`,
      )
      expect(Number(res.rows[0].count)).toBe(300)
    } finally {
      await pg2.close()
    }
  })

  it('should handle an exact 8193-byte (8192 + 1 NUL) LOCK TABLE wire message', async () => {
    const ddl = [
      ...Array.from(
        { length: 214 },
        (_, i) =>
          `CREATE TABLE a_table_with_a_long_name_${String(i).padStart(4, '0')} (id INT);`,
      ),
      'CREATE TABLE boundary_pad_tbl (id INT);',
    ].join('\n')
    await pg.exec(ddl)

    const spy = vi.spyOn(pg, 'execProtocolRawStream')
    const dump = await pgDump({ pg })
    expect(spy.mock.calls.map(([msg]) => msg.byteLength)).toContain(8193)

    const content = await dump.text()
    const pg2 = await PGlite.create()
    try {
      await pg2.exec(content)
      const res = await pg2.query<{ count: string }>(
        `SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public'`,
      )
      expect(Number(res.rows[0].count)).toBe(215)
    } finally {
      await pg2.close()
    }
  })

  it('should dump and restore a wide table whose DECLARE CURSOR exceeds 8 KiB', async () => {
    const colCount = 350
    const colNames = Array.from(
      { length: colCount },
      (_, i) =>
        `a_very_long_column_name_for_wide_table_${String(i).padStart(4, '0')}`,
    )
    await pg.exec(
      `CREATE TABLE wide_table (${colNames.map((c) => `${c} INT`).join(', ')});`,
    )
    await pg.exec(
      `INSERT INTO wide_table VALUES (${colNames.map((_, i) => i).join(', ')});`,
    )

    const dump = await pgDump({ pg })
    const content = await dump.text()

    const pg2 = await PGlite.create()
    try {
      await pg2.exec(content)
      const cols = await pg2.query<{ count: string }>(
        `SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'wide_table'`,
      )
      expect(Number(cols.rows[0].count)).toBe(colCount)

      const row = await pg2.query<Record<string, number>>(
        `SELECT ${colNames[0]}, ${colNames[colCount - 1]} FROM public.wide_table`,
      )
      expect(row.rows).toHaveLength(1)
      expect(row.rows[0][colNames[0]]).toBe(0)
      expect(row.rows[0][colNames[colCount - 1]]).toBe(colCount - 1)
    } finally {
      await pg2.close()
    }
  })

  it('should dump and restore a multi-schema relational tree exceeding 8 KiB', async () => {
    const leafCount = 220
    const leafDdl = Array.from(
      { length: leafCount },
      (_, i) =>
        `CREATE TABLE audit.workspace_branch_audit_event_${String(i).padStart(3, '0')} (
          id INT PRIMARY KEY,
          task_id INT NOT NULL REFERENCES work.tasks(id) ON DELETE CASCADE
        );`,
    ).join('\n')

    await pg.exec(`
      CREATE SCHEMA org;
      CREATE SCHEMA work;
      CREATE SCHEMA audit;
      CREATE FUNCTION audit.touch_task() RETURNS TRIGGER LANGUAGE plpgsql AS $$
      BEGIN NEW.title := NEW.title; RETURN NEW; END; $$;
      CREATE TABLE org.nodes (
        id INT PRIMARY KEY,
        parent_id INT REFERENCES org.nodes(id) ON DELETE CASCADE,
        name TEXT NOT NULL
      );
      CREATE TABLE work.tasks (
        id INT PRIMARY KEY,
        node_id INT NOT NULL REFERENCES org.nodes(id) ON DELETE CASCADE,
        title TEXT NOT NULL
      );
      CREATE INDEX idx_tasks_node_title ON work.tasks (node_id, title);
      CREATE TRIGGER trg_tasks_touch BEFORE UPDATE ON work.tasks
        FOR EACH ROW EXECUTE FUNCTION audit.touch_task();
      ALTER TABLE work.tasks ENABLE ROW LEVEL SECURITY;
      CREATE POLICY tasks_all ON work.tasks FOR ALL TO PUBLIC USING (node_id > 0);
      CREATE VIEW org.v_node_tree AS
      WITH RECURSIVE tree AS (
        SELECT id, parent_id, 0 AS depth, name AS path FROM org.nodes WHERE parent_id IS NULL
        UNION ALL
        SELECT c.id, c.parent_id, t.depth + 1, t.path || '/' || c.name
        FROM org.nodes c JOIN tree t ON t.id = c.parent_id
      ) SELECT id, depth, path FROM tree;
      ${leafDdl}
      INSERT INTO org.nodes VALUES (1, NULL, 'root'), (2, 1, 'eng'), (3, 2, 'db');
      INSERT INTO work.tasks VALUES (10, 3, 'frame wire messages');
      INSERT INTO audit.workspace_branch_audit_event_000 VALUES (1, 10);
      INSERT INTO audit.workspace_branch_audit_event_219 VALUES (2, 10);
    `)

    const snapshot = async (db: PGlite) => ({
      counts: (
        await db.query(`
          SELECT
            (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE c.relkind = 'r' AND n.nspname IN ('org', 'work', 'audit')) AS tables,
            (SELECT count(*)::int FROM pg_constraint con JOIN pg_namespace n ON n.oid = con.connamespace WHERE con.contype = 'f' AND n.nspname IN ('org', 'work', 'audit')) AS fks,
            (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE c.relkind = 'i' AND n.nspname IN ('org', 'work', 'audit')) AS indexes,
            (SELECT count(*)::int FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE NOT t.tgisinternal AND n.nspname IN ('org', 'work', 'audit')) AS triggers,
            (SELECT count(*)::int FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname IN ('org', 'work', 'audit')) AS policies
        `)
      ).rows[0],
      tree: (await db.query('SELECT * FROM org.v_node_tree ORDER BY id')).rows,
      leafRows: (
        await db.query(
          'SELECT id, task_id FROM audit.workspace_branch_audit_event_000 UNION ALL SELECT id, task_id FROM audit.workspace_branch_audit_event_219 ORDER BY id',
        )
      ).rows,
    })

    const before = await snapshot(pg)
    const dump = await pgDump({ pg })
    const content = await dump.text()

    const pg2 = await PGlite.create()
    try {
      await pg2.exec(content)
      expect(await snapshot(pg2)).toEqual(before)
    } finally {
      await pg2.close()
    }
  })

  it('should pass syncToFs: false on pg_dump wire-protocol writes', async () => {
    const ddl = Array.from(
      { length: 40 },
      (_, i) => `CREATE TABLE sync_check_${i} (id INT);`,
    ).join('\n')
    await pg.exec(ddl)

    const syncSpy = vi.spyOn(pg, 'syncToFs')
    const streamSpy = vi.spyOn(pg, 'execProtocolRawStream')

    await pgDump({ pg })

    expect(streamSpy.mock.calls.length).toBeGreaterThan(40)
    for (const [, opts] of streamSpy.mock.calls) {
      expect(opts.syncToFs).toBe(false)
    }
    expect(syncSpy.mock.calls.length).toBeLessThanOrEqual(5)
  })

  it('should propagate rejections from execProtocolRawStream', async () => {
    let calls = 0
    vi.spyOn(pg, 'execProtocolRawStream').mockImplementation(
      (message, options) => {
        calls++
        if (calls === 2) {
          return Promise.resolve().then(() =>
            Promise.reject(new Error('simulated protocol failure')),
          )
        }
        return PGlite.prototype.execProtocolRawStream.call(pg, message, options)
      },
    )

    await expect(pgDump({ pg })).rejects.toThrow('simulated protocol failure')
  })
})
