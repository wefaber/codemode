import { chmodSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { Database } from 'bun:sqlite'
import type { Catalog, ProductEntry } from './catalog.ts'
import type { TokenStore } from './tokens.ts'
import type { Ingress } from './token-limits.ts'

/** One product in the export manifest: exactly what `catalog publish <spec> --url <url>` consumes. */
export type ExportedProduct = { spec: ProductEntry['spec']; url: string }

/**
 * One token in the export manifest (#18 follow-up). `hash` is the stored sha256 — the only credential
 * material in the manifest, and not a usable token by itself: `authenticate` hashes whatever is presented
 * and compares, so a hash alone cannot log in, but the plain token that produced it still can. Treat the
 * manifest file as sensitive anyway. Deliberately absent: the plain token (never stored) and `createdAt`.
 */
export type ExportedToken = {
  label: string
  hash: string
  scopes: string[]
  expiresAt: number | null
  revoked: boolean
  ingress: Ingress | null
  callsPerMinute: number | null
  bytesPerDay: number | null
}

/**
 * The portable gateway state (#18 follow-up, ADR D7): catalog + tokens only. Audit (`runs`) and budget
 * counters (`usage`, `call_usage`) are NOT in the manifest and are lost in a contingency restore — accepted
 * by D7; a full-fidelity copy is `db backup` (VACUUM INTO) instead.
 */
export type GatewayManifest = {
  version: 1
  exportedAt: number
  products: ExportedProduct[]
  tokens: ExportedToken[]
}

export function buildManifest(
  catalog: Catalog,
  tokens: TokenStore,
  now: () => number = Date.now,
): GatewayManifest {
  return {
    version: 1,
    exportedAt: now(),
    products: catalog.list().map((p) => ({ spec: p.spec, url: p.url })),
    tokens: tokens.list().map((t) => ({
      label: t.label,
      hash: t.hash,
      scopes: [...t.scopes],
      expiresAt: t.expiresAt,
      revoked: t.revoked,
      ingress: t.ingress,
      callsPerMinute: t.callsPerMinute,
      bytesPerDay: t.bytesPerDay,
    })),
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

const numOrNull = (v: unknown, what: string): number | null => {
  if (v === null) return null
  if (typeof v !== 'number' || !Number.isFinite(v))
    throw new Error(`manifest: ${what} must be a number or null`)
  return v
}

const parseProductEntry = (p: unknown, i: number): ExportedProduct => {
  if (
    !isRecord(p) ||
    !('spec' in p) ||
    typeof p.url !== 'string' ||
    p.url === ''
  )
    throw new Error(`manifest products[${i}] must be {spec, url}`)
  return { spec: p.spec as ProductEntry['spec'], url: p.url }
}

const parseTokenHash = (t: Record<string, unknown>, i: number): string => {
  if (typeof t.hash !== 'string' || !/^[0-9a-f]{64}$/.test(t.hash))
    throw new Error(
      `manifest tokens[${i}].hash must be a stored sha256 (64 lowercase hex)`,
    )
  return t.hash
}

const parseTokenLabel = (t: Record<string, unknown>, i: number): string => {
  if (typeof t.label !== 'string' || t.label === '')
    throw new Error(`manifest tokens[${i}].label must be a non-empty string`)
  return t.label
}

const parseTokenScopes = (t: Record<string, unknown>, i: number): string[] => {
  if (
    !Array.isArray(t.scopes) ||
    t.scopes.length === 0 ||
    t.scopes.some((s) => typeof s !== 'string')
  )
    throw new Error(`manifest tokens[${i}].scopes must be a non-empty string[]`)
  return t.scopes as string[]
}

const parseTokenRevoked = (t: Record<string, unknown>, i: number): boolean => {
  if (typeof t.revoked !== 'boolean')
    throw new Error(`manifest tokens[${i}].revoked must be a boolean`)
  return t.revoked
}

const parseTokenIngress = (
  t: Record<string, unknown>,
  i: number,
): Ingress | null => {
  const value = t.ingress
  if (value !== null && value !== 'public' && value !== 'tailnet')
    throw new Error(
      `manifest tokens[${i}].ingress must be public, tailnet or null`,
    )
  return value as Ingress | null
}

const parseExportedToken = (t: unknown, i: number): ExportedToken => {
  if (!isRecord(t)) throw new Error(`manifest tokens[${i}] must be an object`)
  const hash = parseTokenHash(t, i)
  const label = parseTokenLabel(t, i)
  const scopes = parseTokenScopes(t, i)
  const revoked = parseTokenRevoked(t, i)
  const ingress = parseTokenIngress(t, i)
  return {
    label,
    hash,
    scopes,
    expiresAt: numOrNull(t.expiresAt, `tokens[${i}].expiresAt`),
    revoked,
    ingress,
    callsPerMinute: numOrNull(t.callsPerMinute, `tokens[${i}].callsPerMinute`),
    bytesPerDay: numOrNull(t.bytesPerDay, `tokens[${i}].bytesPerDay`),
  }
}

/** Validates the envelope and every token row; product specs are re-validated by `catalog.publish` on restore. */
export function parseManifest(raw: unknown): GatewayManifest {
  if (!isRecord(raw)) throw new Error('manifest must be a JSON object')
  if (raw.version !== 1)
    throw new Error(
      `manifest version must be 1, got ${JSON.stringify(raw.version)}`,
    )
  if (typeof raw.exportedAt !== 'number' || !Number.isFinite(raw.exportedAt))
    throw new Error('manifest exportedAt must be a number')
  if (!Array.isArray(raw.products) || !Array.isArray(raw.tokens))
    throw new Error('manifest needs products[] and tokens[] arrays')
  const products = raw.products.map((p, i) => parseProductEntry(p, i))
  const tokens = raw.tokens.map((t, i) => parseExportedToken(t, i))
  return { version: 1, exportedAt: raw.exportedAt, products, tokens }
}

export function readManifest(path: string): GatewayManifest {
  return parseManifest(JSON.parse(readFileSync(path, 'utf8')) as unknown)
}

/**
 * Replays a manifest: products through the same `catalog.publish` a live publish uses (so specs are
 * re-validated and a conflicting major still needs `--accept-major`; a product not on record is not announced as
 * new, since the manifest carries no change log), tokens through the hash-based
 * upsert in the token store. Idempotent: publishing the same spec and restoring the same hashes again
 * leaves the same catalog and token rows.
 */
export function applyManifest(
  manifest: GatewayManifest,
  catalog: Catalog,
  tokens: TokenStore,
  opts: {
    acceptMajor?: boolean
    products?: boolean
    tokensOnly?: boolean
  } = {},
): { products: number; tokens: number } {
  let products = 0
  if (opts.products !== false && !opts.tokensOnly) {
    for (const p of manifest.products) {
      catalog.publish(p.spec, p.url, {
        acceptMajor: opts.acceptMajor,
        announceNew: false,
      })
      products++
    }
  }
  let restoredTokens = 0
  for (const t of manifest.tokens) {
    tokens.restore(t)
    restoredTokens++
  }
  return { products, tokens: restoredTokens }
}

/** A consistent SQLite copy via `VACUUM INTO` — safe against a live WAL database, unlike copying the file. */
export function vacuumBackup(db: Database, outPath: string): string {
  if (existsSync(outPath))
    throw new Error(
      `backup output ${outPath} already exists; refusing to overwrite`,
    )
  mkdirSync(dirname(outPath), { recursive: true })
  db.exec(`VACUUM INTO '${outPath.replaceAll("'", "''")}'`)
  chmodSync(outPath, 0o600)
  return outPath
}
