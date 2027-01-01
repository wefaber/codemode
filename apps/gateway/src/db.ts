import { Database } from 'bun:sqlite'

const SCHEMA = `
    CREATE TABLE IF NOT EXISTS products (
      product    TEXT PRIMARY KEY,
      major      INTEGER NOT NULL,
      version    TEXT NOT NULL,
      url        TEXT NOT NULL,
      spec       TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS tokens (
      token_hash      TEXT PRIMARY KEY,
      label           TEXT NOT NULL,
      scopes          TEXT NOT NULL,
      expires_at      INTEGER,
      revoked         INTEGER NOT NULL DEFAULT 0,
      created_at      INTEGER NOT NULL,
      calls_per_minute INTEGER,
      bytes_per_day   INTEGER,
      ingress         TEXT
    );
    CREATE TABLE IF NOT EXISTS runs (
      run_id        TEXT PRIMARY KEY,
      products      TEXT NOT NULL,
      token_hash    TEXT NOT NULL,
      agent_label   TEXT,
      kind          TEXT NOT NULL,
      ops           TEXT NOT NULL,
      calls         INTEGER NOT NULL,
      ms            INTEGER NOT NULL,
      result_bytes  INTEGER NOT NULL,
      truncated     INTEGER NOT NULL,
      error_code    TEXT,
      spec_versions TEXT NOT NULL,
      via           TEXT NOT NULL,
      created_at    INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS runs_token_time ON runs (token_hash, created_at);
    CREATE TABLE IF NOT EXISTS usage (
      token_hash TEXT NOT NULL,
      day        TEXT NOT NULL,
      bytes      INTEGER NOT NULL,
      PRIMARY KEY (token_hash, day)
    );
    CREATE TABLE IF NOT EXISTS op_changes (
      id         INTEGER PRIMARY KEY,
      product    TEXT NOT NULL,
      op         TEXT NOT NULL,
      scope      TEXT NOT NULL,
      kind       TEXT NOT NULL,
      version    TEXT NOT NULL,
      deprecated TEXT,
      at         INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS op_changes_time ON op_changes (at);
    CREATE TABLE IF NOT EXISTS call_usage (
      token_hash TEXT NOT NULL,
      minute     INTEGER NOT NULL,
      calls      INTEGER NOT NULL,
      PRIMARY KEY (token_hash, minute)
    );
  `

/** Additive migration for databases created before per-token limits / ingress (#30, #32): a NULL limit means
 * "no per-token cap, use the global env limit"; a NULL ingress means "not recorded (pre-provision token)". */
function migrateTokens(db: Database) {
  const columns = new Set(
    db
      .query<{ name: string }, []>('PRAGMA table_info(tokens)')
      .all()
      .map((c) => c.name),
  )
  const added: Record<string, string> = {
    calls_per_minute: 'INTEGER',
    bytes_per_day: 'INTEGER',
    ingress: 'TEXT',
  }
  for (const [name, type] of Object.entries(added))
    if (!columns.has(name))
      db.exec(`ALTER TABLE tokens ADD COLUMN ${name} ${type}`)
}

/**
 * The gateway's own state: catalog and its change log (SPEC §10), tokens, audit rows (SPEC §9) and the budgets:
 * result bytes per day, calls per minute.
 */
export function openDb(path: string): Database {
  const db = new Database(path, { create: true })
  db.exec('PRAGMA journal_mode = WAL')
  db.exec('PRAGMA busy_timeout = 5000')
  db.exec(SCHEMA)
  migrateTokens(db)
  return db
}
