import type { Database } from 'bun:sqlite'
import type { Catalog } from './catalog.ts'
import type { GatewayConfig } from './config.ts'
import { ADMIN_SCOPE, type TokenStore } from './tokens.ts'

export type AdminDeps = {
  db: Database
  config: GatewayConfig
  catalog: Catalog
  tokens: TokenStore
  fetch: typeof fetch
  now: () => number
  startedAt: number
  onError: (err: unknown, where: string) => void
}

export type RunRow = {
  run_id: string
  products: string
  token_hash: string
  label: string | null
  kind: string
  ops: string
  calls: number
  ms: number
  result_bytes: number
  truncated: number
  error_code: string | null
  via: string
  created_at: number
}

export const HASH_SHOWN = 12

export function createAdminContext(deps: AdminDeps) {
  const { db } = deps
  const lastUsed = db.prepare<{ token_hash: string; last: number }, []>(
    'SELECT token_hash, MAX(created_at) AS last FROM runs GROUP BY token_hash',
  )
  const callsAt = db.prepare<{ token_hash: string; calls: number }, [number]>(
    'SELECT token_hash, calls FROM call_usage WHERE minute = ?',
  )
  const bytesOn = db.prepare<{ token_hash: string; bytes: number }, [string]>(
    'SELECT token_hash, bytes FROM usage WHERE day = ?',
  )
  const runsSince = db.prepare<RunRow, [number]>(
    `SELECT r.*, t.label FROM runs r LEFT JOIN tokens t ON t.token_hash = r.token_hash
     WHERE r.created_at >= ? ORDER BY r.created_at DESC`,
  )
  const insertRun = db.prepare(
    `INSERT INTO runs (run_id, products, token_hash, agent_label, kind, ops, calls, ms, result_bytes, truncated,
       error_code, spec_versions, via, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
  return { ...deps, lastUsed, callsAt, bytesOn, runsSince, insertRun }
}

export type AdminContext = ReturnType<typeof createAdminContext>

export const shortHash = (hash: string) => hash.slice(0, HASH_SHOWN)

/** Admin tokens are managed from the host (CLI), never from the panel they unlock. */
export const agentTokens = (ctx: AdminContext) =>
  ctx.tokens.list().filter((t) => !t.scopes.includes(ADMIN_SCOPE))

/**
 * Audits an admin token mutation in `runs` (#30): kind `admin`, no products, target token as subject, so it
 * shows up in the runs list/filter by that token instead of vanishing. Best-effort: the mutation already landed.
 */
export function auditTokenMutation(
  ctx: AdminContext,
  tokenHash: string,
  label: string,
  op: string,
) {
  try {
    ctx.insertRun.run(
      crypto.randomUUID(),
      '',
      tokenHash,
      label,
      'admin',
      JSON.stringify([op]),
      0,
      0,
      0,
      0,
      null,
      '',
      'admin',
      ctx.now(),
    )
  } catch (err) {
    ctx.onError(err, 'admin: audit token mutation')
  }
}
