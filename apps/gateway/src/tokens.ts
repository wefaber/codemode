import type { Database } from 'bun:sqlite'
import type { Principal } from '@wefaber/codemode-mcp'

/** How the product is reached for this token's pair (#32): the product-side token requires this ingress to match
 * the path the gateway's request arrives on. Recorded at import/provision time; the gateway never enforces it. */
export type Ingress = 'public' | 'tailnet'

export const INGRESSES: readonly Ingress[] = ['public', 'tailnet']

/** Per-token caps (#30). A `null` cap means "no per-token limit": the global env limit applies. */
export const MAX_CALLS_PER_MINUTE = 1_000_000
export const MAX_BYTES_PER_DAY = 1_099_511_627_776 // 1 TiB

export function checkLimit(name: string, value: number, max: number): void {
  if (!Number.isInteger(value) || value < 1 || value > max)
    throw new Error(`${name} must be an integer between 1 and ${max}`)
}

export function parseIngress(value: string): Ingress {
  if (!(INGRESSES as readonly string[]).includes(value))
    throw new Error(`Invalid ingress "${value}": expected public or tailnet`)
  return value as Ingress
}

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

export type TokenLimits = {
  label: string
  scopes: readonly string[]
  expiresAt?: number | null
  callsPerMinute?: number | null
  bytesPerDay?: number | null
  ingress?: Ingress | null
}

/**
 * A token as carried by the portable export manifest (#18 follow-up): everything needed to rebuild the row
 * from its stored hash alone. There is deliberately no plain token — authentication hashes the presented
 * candidate and compares to this stored hash (`authenticate` below), so restoring the hash restores the token.
 */
export type RestorableToken = TokenLimits & {
  hash: string
  revoked?: boolean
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

/**
 * Tokens are stored as sha256 (SPEC R9): the plain token is shown once, at creation. Tokens a product already issued
 * (`mck_…`) are imported by hash and keep working (SPEC §7).
 */
export function createTokenStore(db: Database, now: () => number = Date.now) {
  const insert = db.prepare(
    `INSERT INTO tokens (token_hash, label, scopes, expires_at, revoked, created_at,
       calls_per_minute, bytes_per_day, ingress)
     VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?)`,
  )
  // Provisioning is an upsert (#32): re-running it for the same plain token refreshes label/scopes/expiry and
  // limits/ingress and un-revokes the gateway row, instead of failing on the primary key.
  const upsert = db.prepare(
    `INSERT INTO tokens (token_hash, label, scopes, expires_at, revoked, created_at,
       calls_per_minute, bytes_per_day, ingress)
     VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?)
     ON CONFLICT(token_hash) DO UPDATE SET
       label = excluded.label, scopes = excluded.scopes, expires_at = excluded.expires_at,
       revoked = 0, calls_per_minute = excluded.calls_per_minute,
       bytes_per_day = excluded.bytes_per_day, ingress = excluded.ingress`,
  )
  const find = db.prepare<Row, [string]>(
    'SELECT * FROM tokens WHERE token_hash = ?',
  )
  const list = db.prepare<Row, []>(
    'SELECT * FROM tokens ORDER BY created_at DESC',
  )
  const revokeStmt = db.prepare(
    'UPDATE tokens SET revoked = 1 WHERE token_hash = ?',
  )
  const setLimitsStmt = db.prepare(
    `UPDATE tokens SET calls_per_minute = ?, bytes_per_day = ?, ingress = ?
     WHERE token_hash = ?`,
  )
  // Restore is an upsert by hash (#18 follow-up): replaying a manifest twice updates the same row instead of
  // failing on the primary key. `created_at` is set only on the first insert, so a re-run changes nothing else.
  const restoreStmt = db.prepare(
    `INSERT INTO tokens (token_hash, label, scopes, expires_at, revoked, created_at,
       calls_per_minute, bytes_per_day, ingress)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(token_hash) DO UPDATE SET
       label = excluded.label, scopes = excluded.scopes, expires_at = excluded.expires_at,
       revoked = excluded.revoked, calls_per_minute = excluded.calls_per_minute,
       bytes_per_day = excluded.bytes_per_day, ingress = excluded.ingress`,
  )

  const info = (row: Row): TokenInfo => ({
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

  const checked = (opts: TokenLimits) => {
    if (opts.callsPerMinute != null)
      checkLimit('callsPerMinute', opts.callsPerMinute, MAX_CALLS_PER_MINUTE)
    if (opts.bytesPerDay != null)
      checkLimit('bytesPerDay', opts.bytesPerDay, MAX_BYTES_PER_DAY)
    if (opts.ingress != null) parseIngress(opts.ingress)
  }

  const add = (
    token: string,
    label: string,
    scopes: readonly string[],
    expiresAt: number | null,
    admin = false,
    limits?: Pick<TokenLimits, 'callsPerMinute' | 'bytesPerDay' | 'ingress'>,
  ) => {
    if (!admin) checkScopes(scopes)
    if (label.trim() === '') throw new Error('A token needs a label')
    if (limits) checked({ label, scopes, ...limits })
    const hash = sha256Hex(token)
    insert.run(
      hash,
      label,
      scopes.join(','),
      expiresAt,
      now(),
      limits?.callsPerMinute ?? null,
      limits?.bytesPerDay ?? null,
      limits?.ingress ?? null,
    )
    return hash
  }

  const principalOf = (hash: string): GatewayPrincipal | null => {
    const row = find.get(hash)
    if (!row || row.revoked === 1 || row.scopes === ADMIN_SCOPE) return null
    if (row.expires_at !== null && row.expires_at <= now()) return null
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
  const byPrefix = (prefix: string): Row => {
    const matches = list.all().filter((r) => r.token_hash.startsWith(prefix))
    if (prefix.length < 6 || matches.length !== 1)
      throw new Error(
        `"${prefix}" must match exactly one token hash (6+ characters)`,
      )
    return matches[0]!
  }

  return {
    /** A new `wcm_gateway_<32 hex>` token. The plain value is returned once and never stored. */
    create(opts: TokenLimits) {
      const token = `wcm_gateway_${randomHex(16)}`
      const hash = add(
        token,
        opts.label,
        opts.scopes,
        opts.expiresAt ?? null,
        false,
        opts,
      )
      return { token, hash }
    },
    /**
     * A new `wcm_admin_<64 hex>` token for the panel process. It lives in the same table with the single scope
     * `admin`, so revoking and listing work the same, but it never authenticates an agent and an agent token never
     * opens `/admin`.
     */
    createAdmin(opts: { label: string; expiresAt?: number | null }) {
      const token = `wcm_admin_${randomHex(32)}`
      const hash = add(
        token,
        opts.label,
        [ADMIN_SCOPE],
        opts.expiresAt ?? null,
        true,
      )
      return { token, hash }
    },
    /** Registers a token that already exists elsewhere (a product's `mck_…`). Only its hash is kept. */
    importToken(opts: TokenLimits & { token: string }) {
      return add(
        opts.token,
        opts.label,
        opts.scopes,
        opts.expiresAt ?? null,
        false,
        opts,
      )
    },
    /**
     * Imports or refreshes a product-issued token in the gateway (#32): the same plain token re-provisioned
     * updates label/scopes/expiry/limits/ingress and un-revokes this side. The product side (its `api_tokens`
     * row, including its own `ingress`) must already exist; this only mirrors it here by hash.
     */
    provision(opts: TokenLimits & { token: string }): string {
      checkScopes(opts.scopes)
      if (opts.label.trim() === '') throw new Error('A token needs a label')
      checked(opts)
      const hash = sha256Hex(opts.token)
      upsert.run(
        hash,
        opts.label,
        opts.scopes.join(','),
        opts.expiresAt ?? null,
        now(),
        opts.callsPerMinute ?? null,
        opts.bytesPerDay ?? null,
        opts.ingress ?? null,
      )
      return hash
    },
    /**
     * Rebuilds a token row from its stored sha256 hash alone (manifest restore, #18 follow-up). Works because
     * lookup is `sha256Hex(candidate) === token_hash` with no salt or pepper: whoever presents the original
     * plain token hashes to exactly this value again. Idempotent: the upsert keys on the hash, so replaying
     * the same manifest entry updates label/scopes/expiry/limits/ingress/revoked in place. An admin token
     * (the single scope `admin`) restores as an admin token; any other `admin` scope is refused by `checkScopes`.
     */
    restore(opts: RestorableToken): string {
      if (!/^[0-9a-f]{64}$/.test(opts.hash))
        throw new Error(
          'A restored token hash must be the stored sha256 hex (64 lowercase hex characters)',
        )
      const isAdmin = opts.scopes.length === 1 && opts.scopes[0] === ADMIN_SCOPE
      if (!isAdmin) checkScopes(opts.scopes)
      if (opts.label.trim() === '') throw new Error('A token needs a label')
      checked(opts)
      restoreStmt.run(
        opts.hash,
        opts.label,
        opts.scopes.join(','),
        opts.expiresAt ?? null,
        opts.revoked ? 1 : 0,
        now(),
        opts.callsPerMinute ?? null,
        opts.bytesPerDay ?? null,
        opts.ingress ?? null,
      )
      return opts.hash
    },
    /** The caller behind `Authorization: Bearer <token>` (or the bare token), or `null` when it is missing, unknown, revoked or expired. */
    authenticate(request: Request): GatewayPrincipal | null {
      const token = bearer(request)
      return token ? principalOf(sha256Hex(token)) : null
    },
    /**
     * The agent behind a stored token hash, or `null` when it is unknown, revoked, expired or an admin token. OAuth
     * grants (`oauth.ts`) resolve to their parent token this way on every request, so revoking the parent revokes them.
     */
    principal: principalOf,
    /** The admin behind `Authorization: Bearer wcm_admin_…`, or `null`. Agent tokens never pass, whatever their scopes. */
    authenticateAdmin(
      request: Request,
    ): { hash: string; label: string } | null {
      const token = bearer(request)
      if (!token?.startsWith('wcm_admin_')) return null
      const row = find.get(sha256Hex(token))
      if (!row || row.revoked === 1 || row.scopes !== ADMIN_SCOPE) return null
      if (row.expires_at !== null && row.expires_at <= now()) return null
      return { hash: row.token_hash, label: row.label }
    },
    list: () => list.all().map(info),
    /** Revokes by hash prefix; the prefix must match exactly one token. */
    revoke(prefix: string): TokenInfo {
      const row = byPrefix(prefix)
      revokeStmt.run(row.token_hash)
      return { ...info(row), revoked: true }
    },
    /**
     * Sets or clears a token's per-token caps / recorded ingress (#30, #32), by hash prefix. `undefined` keeps
     * the current value; `null` clears it back to the global default (or, for ingress, to "not recorded").
     */
    setLimits(
      prefix: string,
      next: {
        callsPerMinute?: number | null
        bytesPerDay?: number | null
        ingress?: Ingress | null
      },
    ): TokenInfo {
      const row = byPrefix(prefix)
      checked({
        label: row.label,
        scopes: row.scopes.split(','),
        callsPerMinute: next.callsPerMinute,
        bytesPerDay: next.bytesPerDay,
        ingress: next.ingress,
      })
      setLimitsStmt.run(
        next.callsPerMinute === undefined
          ? row.calls_per_minute
          : next.callsPerMinute,
        next.bytesPerDay === undefined ? row.bytes_per_day : next.bytesPerDay,
        next.ingress === undefined ? row.ingress : next.ingress,
        row.token_hash,
      )
      return info(byPrefix(row.token_hash))
    },
    /**
     * Resolves a token for `token check` / the admin check (#32): by plain token, full hash, hash prefix
     * (6+ hex chars) or exact label, in that order. `null` when nothing matches; throws when ambiguous.
     */
    inspect(selector: string): TokenInfo | null {
      const all = list.all()
      const one = (matches: Row[], what: string): Row | null => {
        if (matches.length === 0) return null
        if (matches.length > 1)
          throw new Error(
            `"${selector}" matches ${matches.length} tokens by ${what}`,
          )
        return matches[0]!
      }
      const byHash = find.get(selector)
      if (byHash) return info(byHash)
      const byPlain = find.get(sha256Hex(selector))
      if (byPlain) return info(byPlain)
      if (/^[0-9a-f]{6,64}$/.test(selector)) {
        const hit = one(
          all.filter((r) => r.token_hash.startsWith(selector)),
          'hash prefix',
        )
        if (hit) return info(hit)
      }
      const byLabel = one(
        all.filter((r) => r.label === selector),
        'label',
      )
      return byLabel ? info(byLabel) : null
    },
  }
}

export type TokenStore = ReturnType<typeof createTokenStore>
