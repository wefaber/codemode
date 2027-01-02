import type { Database } from 'bun:sqlite'
import type { Principal } from '@wefaber/codemode-mcp'
import {
  checkLimit,
  MAX_BYTES_PER_DAY,
  MAX_CALLS_PER_MINUTE,
  parseIngress,
  type Ingress,
  type RestorableToken,
  type TokenLimits,
} from './token-limits.ts'

/** Gateway handlers carry no tenancy: the products resolve it from the forwarded identity. */
export type GatewayPrincipal = Principal<null> & {
  /** Per-token calls/minute cap, resolved by the gateway against the global default when `null` (#30). */
  callsPerMinute: number | null
  /** Per-token result bytes/day cap, resolved likewise when `null` (#30). */
  bytesPerDay: number | null
  /** Recorded expected product ingress for this token's pair, or `null` when never provisioned with one (#32). */
  ingress: Ingress | null
}

export type TokenInfo = {
  hash: string
  label: string
  scopes: string[]
  expiresAt: number | null
  revoked: boolean
  createdAt: number
  callsPerMinute: number | null
  bytesPerDay: number | null
  ingress: Ingress | null
}

type Row = {
  token_hash: string
  label: string
  scopes: string
  expires_at: number | null
  revoked: number
  created_at: number
  calls_per_minute: number | null
  bytes_per_day: number | null
  ingress: string | null
}

const SCOPE = /^[a-z]+:(read|write|admin)$/

/** The one scope of an admin token (`wcm_admin_…`): it opens `/admin/*` on loopback and nothing an agent uses. */
export const ADMIN_SCOPE = 'admin'

const bearer = (request: Request) =>
  parseAuthorization(request.headers.get('authorization'))

const randomHex = (bytes: number) =>
  [...crypto.getRandomValues(new Uint8Array(bytes))]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')

export const sha256Hex = (text: string): string =>
  new Bun.CryptoHasher('sha256').update(text).digest('hex')

/** Agents often paste the credential into the header without the `Bearer` scheme, so a lone token is accepted too. */
export function parseAuthorization(header: string | null): string | null {
  if (header === null) return null
  const bearer = /^Bearer\s+(\S+)$/i.exec(header)?.[1]
  if (bearer) return bearer
  return /^\S+$/.test(header) && !/^Bearer$/i.test(header) ? header : null
}

function checkScopes(scopes: readonly string[]): void {
  if (scopes.length === 0) throw new Error('A token needs at least one scope')
  if (scopes.includes(ADMIN_SCOPE))
    throw new Error(
      'The admin scope belongs to admin tokens only (token admin-create)',
    )
  for (const scope of scopes)
    if (!SCOPE.test(scope))
      throw new Error(
        `Invalid scope "${scope}": expected product:read|write|admin`,
      )
}

const infoOf = (row: Row): TokenInfo => ({
  hash: row.token_hash,
  label: row.label,
  scopes: row.scopes.split(','),
  expiresAt: row.expires_at,
  revoked: row.revoked === 1,
  createdAt: row.created_at,
  callsPerMinute: row.calls_per_minute,
  bytesPerDay: row.bytes_per_day,
  ingress: row.ingress === null ? null : parseIngress(row.ingress),
})

type LimitFields = Pick<
  TokenLimits,
  'callsPerMinute' | 'bytesPerDay' | 'ingress'
>

function checkedLimits(opts: LimitFields) {
  if (opts.callsPerMinute != null)
    checkLimit('callsPerMinute', opts.callsPerMinute, MAX_CALLS_PER_MINUTE)
  if (opts.bytesPerDay != null)
    checkLimit('bytesPerDay', opts.bytesPerDay, MAX_BYTES_PER_DAY)
  if (opts.ingress != null) parseIngress(opts.ingress)
}

function makeStore(db: Database, now: () => number) {
  return {
    now,
    insert: db.prepare(
      `INSERT INTO tokens (token_hash, label, scopes, expires_at, revoked, created_at,
       calls_per_minute, bytes_per_day, ingress)
     VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?)`,
    ),
    // Provisioning is an upsert (#32): re-running it for the same plain token refreshes label/scopes/expiry and
    // limits/ingress and un-revokes the gateway row, instead of failing on the primary key.
    upsert: db.prepare(
      `INSERT INTO tokens (token_hash, label, scopes, expires_at, revoked, created_at,
       calls_per_minute, bytes_per_day, ingress)
     VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?)
     ON CONFLICT(token_hash) DO UPDATE SET
       label = excluded.label, scopes = excluded.scopes, expires_at = excluded.expires_at,
       revoked = 0, calls_per_minute = excluded.calls_per_minute,
       bytes_per_day = excluded.bytes_per_day, ingress = excluded.ingress`,
    ),
    find: db.prepare<Row, [string]>(
      'SELECT * FROM tokens WHERE token_hash = ?',
    ),
    listRows: db.prepare<Row, []>(
      'SELECT * FROM tokens ORDER BY created_at DESC',
    ),
    revokeStmt: db.prepare(
      'UPDATE tokens SET revoked = 1 WHERE token_hash = ?',
    ),
    setLimitsStmt: db.prepare(
      `UPDATE tokens SET calls_per_minute = ?, bytes_per_day = ?, ingress = ?
     WHERE token_hash = ?`,
    ),
    // Restore is an upsert by hash (#18 follow-up): replaying a manifest twice updates the same row instead of
    // failing on the primary key. `created_at` is set only on the first insert, so a re-run changes nothing else.
    restoreStmt: db.prepare(
      `INSERT INTO tokens (token_hash, label, scopes, expires_at, revoked, created_at,
       calls_per_minute, bytes_per_day, ingress)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(token_hash) DO UPDATE SET
       label = excluded.label, scopes = excluded.scopes, expires_at = excluded.expires_at,
       revoked = excluded.revoked, calls_per_minute = excluded.calls_per_minute,
       bytes_per_day = excluded.bytes_per_day, ingress = excluded.ingress`,
    ),
  }
}

type Store = ReturnType<typeof makeStore>

function addToken(
  store: Store,
  token: string,
  label: string,
  scopes: readonly string[],
  expiresAt: number | null,
  admin = false,
  limits?: LimitFields,
) {
  if (!admin) checkScopes(scopes)
  if (label.trim() === '') throw new Error('A token needs a label')
  if (limits) checkedLimits(limits)
  const hash = sha256Hex(token)
  store.insert.run(
    hash,
    label,
    scopes.join(','),
    expiresAt,
    store.now(),
    limits?.callsPerMinute ?? null,
    limits?.bytesPerDay ?? null,
    limits?.ingress ?? null,
  )
  return hash
}

function principalOf(store: Store, hash: string): GatewayPrincipal | null {
  const row = store.find.get(hash)
  if (!row || row.revoked === 1 || row.scopes === ADMIN_SCOPE) return null
  if (row.expires_at !== null && row.expires_at <= store.now()) return null
  return {
    tokenId: row.token_hash,
    scopes: row.scopes.split(','),
    ctx: null,
    label: row.label,
    callsPerMinute: row.calls_per_minute,
    bytesPerDay: row.bytes_per_day,
    ingress: row.ingress === null ? null : parseIngress(row.ingress),
  }
}

/** The single row whose hash starts with `prefix` (6+ chars), for the mutations keyed by the short hash. */
function byPrefix(store: Store, prefix: string): Row {
  const matches = store.listRows
    .all()
    .filter((r) => r.token_hash.startsWith(prefix))
  if (prefix.length < 6 || matches.length !== 1)
    throw new Error(
      `"${prefix}" must match exactly one token hash (6+ characters)`,
    )
  return matches[0]!
}

function provisionToken(store: Store, opts: TokenLimits & { token: string }) {
  checkScopes(opts.scopes)
  if (opts.label.trim() === '') throw new Error('A token needs a label')
  checkedLimits(opts)
  const hash = sha256Hex(opts.token)
  store.upsert.run(
    hash,
    opts.label,
    opts.scopes.join(','),
    opts.expiresAt ?? null,
    store.now(),
    opts.callsPerMinute ?? null,
    opts.bytesPerDay ?? null,
    opts.ingress ?? null,
  )
  return hash
}

function restoreToken(store: Store, opts: RestorableToken) {
  if (!/^[0-9a-f]{64}$/.test(opts.hash))
    throw new Error(
      'A restored token hash must be the stored sha256 hex (64 lowercase hex characters)',
    )
  const isAdmin = opts.scopes.length === 1 && opts.scopes[0] === ADMIN_SCOPE
  if (!isAdmin) checkScopes(opts.scopes)
  if (opts.label.trim() === '') throw new Error('A token needs a label')
  checkedLimits(opts)
  store.restoreStmt.run(
    opts.hash,
    opts.label,
    opts.scopes.join(','),
    opts.expiresAt ?? null,
    opts.revoked ? 1 : 0,
    store.now(),
    opts.callsPerMinute ?? null,
    opts.bytesPerDay ?? null,
    opts.ingress ?? null,
  )
  return opts.hash
}

function authenticateAdmin(
  store: Store,
  request: Request,
): { hash: string; label: string } | null {
  const token = bearer(request)
  if (!token?.startsWith('wcm_admin_')) return null
  const row = store.find.get(sha256Hex(token))
  if (!row || row.revoked === 1 || row.scopes !== ADMIN_SCOPE) return null
  if (row.expires_at !== null && row.expires_at <= store.now()) return null
  return { hash: row.token_hash, label: row.label }
}

function setLimitsFor(
  store: Store,
  prefix: string,
  next: {
    callsPerMinute?: number | null
    bytesPerDay?: number | null
    ingress?: Ingress | null
  },
): TokenInfo {
  const row = byPrefix(store, prefix)
  checkedLimits({
    callsPerMinute: next.callsPerMinute,
    bytesPerDay: next.bytesPerDay,
    ingress: next.ingress,
  })
  store.setLimitsStmt.run(
    next.callsPerMinute === undefined
      ? row.calls_per_minute
      : next.callsPerMinute,
    next.bytesPerDay === undefined ? row.bytes_per_day : next.bytesPerDay,
    next.ingress === undefined ? row.ingress : next.ingress,
    row.token_hash,
  )
  return infoOf(byPrefix(store, row.token_hash))
}

const oneOf = (selector: string, matches: Row[], what: string): Row | null => {
  if (matches.length === 0) return null
  if (matches.length > 1)
    throw new Error(`"${selector}" matches ${matches.length} tokens by ${what}`)
  return matches[0]!
}

/**
 * Resolves a token for `token check` / the admin check (#32): by plain token, full hash, hash prefix
 * (6+ hex chars) or exact label, in that order. `null` when nothing matches; throws when ambiguous.
 */
function inspectToken(store: Store, selector: string): TokenInfo | null {
  const byHash = store.find.get(selector)
  if (byHash) return infoOf(byHash)
  const byPlain = store.find.get(sha256Hex(selector))
  if (byPlain) return infoOf(byPlain)
  if (/^[0-9a-f]{6,64}$/.test(selector)) {
    const hit = oneOf(
      selector,
      store.listRows.all().filter((r) => r.token_hash.startsWith(selector)),
      'hash prefix',
    )
    if (hit) return infoOf(hit)
  }
  const byLabel = oneOf(
    selector,
    store.listRows.all().filter((r) => r.label === selector),
    'label',
  )
  return byLabel ? infoOf(byLabel) : null
}

/** A new `wcm_gateway_<32 hex>` token. The plain value is returned once and never stored. */
function createToken(store: Store, opts: TokenLimits) {
  const token = `wcm_gateway_${randomHex(16)}`
  const hash = addToken(
    store,
    token,
    opts.label,
    opts.scopes,
    opts.expiresAt ?? null,
    false,
    opts,
  )
  return { token, hash }
}

/**
 * A new `wcm_admin_<64 hex>` token for the panel process. It lives in the same table with the single scope
 * `admin`, so revoking and listing work the same, but it never authenticates an agent and an agent token never
 * opens `/admin`.
 */
function createAdminToken(
  store: Store,
  opts: { label: string; expiresAt?: number | null },
) {
  const token = `wcm_admin_${randomHex(32)}`
  const hash = addToken(
    store,
    token,
    opts.label,
    [ADMIN_SCOPE],
    opts.expiresAt ?? null,
    true,
  )
  return { token, hash }
}

/** Registers a token that already exists elsewhere (a product's `mck_…`). Only its hash is kept. */
function importExisting(store: Store, opts: TokenLimits & { token: string }) {
  return addToken(
    store,
    opts.token,
    opts.label,
    opts.scopes,
    opts.expiresAt ?? null,
    false,
    opts,
  )
}

function revokeToken(store: Store, prefix: string): TokenInfo {
  const row = byPrefix(store, prefix)
  store.revokeStmt.run(row.token_hash)
  return { ...infoOf(row), revoked: true }
}

/**
 * Tokens are stored as sha256 (SPEC R9): the plain token is shown once, at creation. Tokens a product already issued
 * (`mck_…`) are imported by hash and keep working (SPEC §7).
 */
export function createTokenStore(db: Database, now: () => number = Date.now) {
  const store = makeStore(db, now)
  return {
    create: (opts: TokenLimits) => createToken(store, opts),
    createAdmin: (opts: { label: string; expiresAt?: number | null }) =>
      createAdminToken(store, opts),
    importToken: (opts: TokenLimits & { token: string }) =>
      importExisting(store, opts),
    /**
     * Imports or refreshes a product-issued token in the gateway (#32): the same plain token re-provisioned
     * updates label/scopes/expiry/limits/ingress and un-revokes this side. The product side (its `api_tokens`
     * row, including its own `ingress`) must already exist; this only mirrors it here by hash.
     */
    provision: (opts: TokenLimits & { token: string }) =>
      provisionToken(store, opts),
    /**
     * Rebuilds a token row from its stored sha256 hash alone (manifest restore, #18 follow-up). Works because
     * lookup is `sha256Hex(candidate) === token_hash` with no salt or pepper: whoever presents the original
     * plain token hashes to exactly this value again. Idempotent: the upsert keys on the hash, so replaying
     * the same manifest entry updates label/scopes/expiry/limits/ingress/revoked in place. An admin token
     * (the single scope `admin`) restores as an admin token; any other `admin` scope is refused by `checkScopes`.
     */
    restore: (opts: RestorableToken) => restoreToken(store, opts),
    /** The caller behind `Authorization: Bearer <token>` (or the bare token), or `null` when it is missing, unknown, revoked or expired. */
    authenticate(request: Request): GatewayPrincipal | null {
      const token = bearer(request)
      return token ? principalOf(store, sha256Hex(token)) : null
    },
    /**
     * The agent behind a stored token hash, or `null` when it is unknown, revoked, expired or an admin token. OAuth
     * grants (`oauth.ts`) resolve to their parent token this way on every request, so revoking the parent revokes them.
     */
    principal: (hash: string) => principalOf(store, hash),
    /** The admin behind `Authorization: Bearer wcm_admin_…`, or `null`. Agent tokens never pass, whatever their scopes. */
    authenticateAdmin: (request: Request) => authenticateAdmin(store, request),
    list: () => store.listRows.all().map(infoOf),
    /** Revokes by hash prefix; the prefix must match exactly one token. */
    revoke: (prefix: string) => revokeToken(store, prefix),
    /**
     * Sets or clears a token's per-token caps / recorded ingress (#30, #32), by hash prefix. `undefined` keeps
     * the current value; `null` clears it back to the global default (or, for ingress, to "not recorded").
     */
    setLimits: (
      prefix: string,
      next: {
        callsPerMinute?: number | null
        bytesPerDay?: number | null
        ingress?: Ingress | null
      },
    ) => setLimitsFor(store, prefix, next),
    /**
     * Resolves a token for `token check` / the admin check (#32): by plain token, full hash, hash prefix
     * (6+ hex chars) or exact label, in that order. `null` when nothing matches; throws when ambiguous.
     */
    inspect: (selector: string) => inspectToken(store, selector),
  }
}

export type TokenStore = ReturnType<typeof createTokenStore>
