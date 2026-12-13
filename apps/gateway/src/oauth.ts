import type { Database } from 'bun:sqlite'
import { sha256Hex, type GatewayPrincipal } from './tokens.ts'

/**
 * OAuth 2.1 front door for connectors that reserve the `Authorization` header for their own sign-in (claude.ai,
 * Claude Desktop and mobile, Claude Code connectors). Same model as wegraph's ADR 0006 phase A: the person pastes an
 * existing gateway token once on `/oauth/authorize`, and every OAuth token issued from that grant acts as that
 * parent token (same hash, scopes, budgets and product pairs). Nothing new is stored about the person.
 *
 * - Discovery: `/.well-known/oauth-protected-resource[/mcp]` (RFC 9728) and `/.well-known/oauth-authorization-server`
 *   (RFC 8414). `/mcp` answers 401 with `resource_metadata` so clients find them.
 * - Clients register themselves (RFC 7591 DCR) as public clients; redirect URIs are allowlisted.
 * - Authorization code + PKCE S256 only. Codes live 60 s and are single use.
 * - Access tokens live 1 h; refresh tokens 30 days and rotate on every use (OAuth 2.1 for public clients).
 * - Every secret (codes, access and refresh tokens) is stored as sha256 only, like the gateway's own tokens (R9).
 * - Revoking the parent token revokes every grant at once: the parent is looked up on each request.
 *
 * Bearer tokens keep working unchanged for CLIs, hooks and agents on the VPS. OAuth is additive and only on when
 * `WCM_PUBLIC_URL` is set.
 */

export const OAUTH_ACCESS_PREFIX = 'wcm_oat_'
const REFRESH_PREFIX = 'wcm_ort_'
const CODE_TTL_MS = 60_000
const ACCESS_TTL_MS = 60 * 60_000
const REFRESH_TTL_MS = 30 * 24 * 60 * 60_000
const MAX_CLIENTS = 500
const MAX_FAILURES = 20
const FAILURE_WINDOW_MS = 10 * 60_000

/** Hosted Claude apps use this fixed callback; Claude Code a loopback one on any port (RFC 8252). */
export const DEFAULT_REDIRECTS = [
  'https://claude.ai/api/mcp/auth_callback',
  'https://claude.com/api/mcp/auth_callback',
]

export type OAuthConfig = {
  /** Public origin of the gateway, e.g. `https://mcp.wefaber.net`. */
  publicUrl: string
  /** Exact redirect URIs accepted besides loopback `/callback`. */
  redirects: readonly string[]
}

export function migrateOAuth(db: Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS oauth_clients (
      client_id     TEXT PRIMARY KEY,
      client_name   TEXT,
      redirect_uris TEXT NOT NULL,
      created_at    INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS oauth_codes (
      code_hash    TEXT PRIMARY KEY,
      client_id    TEXT NOT NULL,
      redirect_uri TEXT NOT NULL,
      challenge    TEXT NOT NULL,
      token_hash   TEXT NOT NULL,
      expires_at   INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS oauth_grants (
      access_hash     TEXT PRIMARY KEY,
      refresh_hash    TEXT NOT NULL UNIQUE,
      client_id       TEXT NOT NULL,
      token_hash      TEXT NOT NULL,
      access_expires  INTEGER NOT NULL,
      refresh_expires INTEGER NOT NULL,
      created_at      INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS oauth_grants_token ON oauth_grants (token_hash);
  `)
}

const randomToken = (prefix: string, bytes = 32) =>
  prefix +
  Buffer.from(crypto.getRandomValues(new Uint8Array(bytes))).toString(
    'base64url',
  )

const s256 = (verifier: string) =>
  new Bun.CryptoHasher('sha256').update(verifier).digest('base64url')

const isLoopbackCallback = (uri: string) => {
  try {
    const u = new URL(uri)
    return (
      u.protocol === 'http:' &&
      (u.hostname === 'localhost' || u.hostname === '127.0.0.1') &&
      u.pathname === '/callback' &&
      u.search === '' &&
      u.hash === ''
    )
  } catch {
    return false
  }
}

const escapeHtml = (text: string) =>
  text.replace(
    /[&<>"']/g,
    (c) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[
        c
      ]!,
  )

const json = (body: unknown, status = 200) =>
  Response.json(body, {
    status,
    headers: { 'cache-control': 'no-store', pragma: 'no-cache' },
  })

const oauthError = (error: string, description: string, status = 400) =>
  json({ error, error_description: description }, status)

type ClientRow = {
  client_id: string
  client_name: string | null
  redirect_uris: string
}
type CodeRow = {
  code_hash: string
  client_id: string
  redirect_uri: string
  challenge: string
  token_hash: string
  expires_at: number
}
type GrantRow = {
  access_hash: string
  refresh_hash: string
  client_id: string
  token_hash: string
  access_expires: number
  refresh_expires: number
}

type AuthorizeParams = {
  clientId: string
  redirectUri: string
  challenge: string
  state: string | null
}

export function createOAuth(deps: {
  db: Database
  config: OAuthConfig
  /** The gateway token store's lookup by hash: unknown, revoked, expired and admin tokens are `null`. */
  principal: (hash: string) => GatewayPrincipal | null
  now?: () => number
}) {
  const { db, config, principal } = deps
  const now = deps.now ?? Date.now
  const origin = config.publicUrl.replace(/\/+$/, '')
  const resource = `${origin}/mcp`
  const metadataUrl = `${origin}/.well-known/oauth-protected-resource`
  migrateOAuth(db)

  const findClient = db.prepare<ClientRow, [string]>(
    'SELECT * FROM oauth_clients WHERE client_id = ?',
  )
  const countClients = db.prepare<{ n: number }, []>(
    'SELECT COUNT(*) AS n FROM oauth_clients',
  )
  const insertClient = db.prepare(
    'INSERT INTO oauth_clients (client_id, client_name, redirect_uris, created_at) VALUES (?, ?, ?, ?)',
  )
  const insertCode = db.prepare(
    `INSERT INTO oauth_codes (code_hash, client_id, redirect_uri, challenge, token_hash, expires_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  )
  const takeCode = db.prepare<CodeRow, [string]>(
    'DELETE FROM oauth_codes WHERE code_hash = ? RETURNING *',
  )
  const insertGrant = db.prepare(
    `INSERT INTO oauth_grants (access_hash, refresh_hash, client_id, token_hash, access_expires, refresh_expires,
       created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
  )
  const findAccess = db.prepare<GrantRow, [string]>(
    'SELECT * FROM oauth_grants WHERE access_hash = ?',
  )
  const takeRefresh = db.prepare<GrantRow, [string]>(
    'DELETE FROM oauth_grants WHERE refresh_hash = ? RETURNING *',
  )
  const prune = db.prepare(
    'DELETE FROM oauth_grants WHERE refresh_expires <= ?',
  )
  const pruneCodes = db.prepare('DELETE FROM oauth_codes WHERE expires_at <= ?')

  // Failed pastes, in memory and global: no address is stored (house rule). Tokens carry 128+ bits, so this is a
  // brake on noise, not the security boundary.
  let failures: number[] = []
  const tooManyFailures = () => {
    const t = now()
    failures = failures.filter((at) => t - at < FAILURE_WINDOW_MS)
    return failures.length >= MAX_FAILURES
  }

  const redirectAllowed = (uri: string) =>
    config.redirects.includes(uri) || isLoopbackCallback(uri)

  const protectedResource = () =>
    json({
      resource,
      authorization_servers: [origin],
      bearer_methods_supported: ['header'],
      resource_name: 'WeFaber Code Mode gateway',
    })

  const authorizationServer = () =>
    json({
      issuer: origin,
      authorization_endpoint: `${origin}/oauth/authorize`,
      token_endpoint: `${origin}/oauth/token`,
      registration_endpoint: `${origin}/oauth/register`,
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
    })

  const register = async (request: Request) => {
    let body: { redirect_uris?: unknown; client_name?: unknown }
    try {
      body = (await request.json()) as typeof body
    } catch {
      return oauthError('invalid_client_metadata', 'The body is not JSON')
    }
    const uris = body.redirect_uris
    if (
      !Array.isArray(uris) ||
      uris.length === 0 ||
      uris.length > 5 ||
      !uris.every((u) => typeof u === 'string' && redirectAllowed(u))
    )
      return oauthError(
        'invalid_redirect_uri',
        'Only the Claude callback and loopback /callback redirects are accepted',
      )
    if (countClients.get()!.n >= MAX_CLIENTS)
      return oauthError('invalid_client_metadata', 'Too many clients', 503)
    const name =
      typeof body.client_name === 'string'
        ? body.client_name.slice(0, 100)
        : null
    const clientId = randomToken('wcm_client_', 16)
    insertClient.run(clientId, name, JSON.stringify(uris), now())
    return json(
      {
        client_id: clientId,
        client_id_issued_at: Math.floor(now() / 1000),
        client_name: name ?? undefined,
        redirect_uris: uris,
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none',
      },
      201,
    )
  }

  /** Validates the client and redirect before anything is shown, so a bad request never redirects (RFC 6749 4.1.2.1). */
  const readAuthorize = (
    get: (name: string) => string | null,
  ): AuthorizeParams | Response => {
    const clientId = get('client_id') ?? ''
    const redirectUri = get('redirect_uri') ?? ''
    const client = findClient.get(clientId)
    if (!client)
      return page(
        'No se pudo continuar',
        'La aplicación no está registrada.',
        400,
      )
    const registered = JSON.parse(client.redirect_uris) as string[]
    if (!registered.includes(redirectUri) || !redirectAllowed(redirectUri))
      return page(
        'No se pudo continuar',
        'La dirección de retorno no coincide.',
        400,
      )
    const state = get('state')
    const back = (error: string) => {
      const u = new URL(redirectUri)
      u.searchParams.set('error', error)
      if (state) u.searchParams.set('state', state)
      return Response.redirect(u.toString(), 302)
    }
    if (get('response_type') !== 'code')
      return back('unsupported_response_type')
    const challenge = get('code_challenge') ?? ''
    if (
      get('code_challenge_method') !== 'S256' ||
      !/^[\w-]{43,128}$/.test(challenge)
    )
      return back('invalid_request')
    const res = get('resource')
    if (
      res &&
      res.replace(/\/+$/, '') !== resource &&
      res.replace(/\/+$/, '') !== origin
    )
      return back('invalid_target')
    return { clientId, redirectUri, challenge, state }
  }

  const consentForm = (p: AuthorizeParams, error?: string) => {
    const host = new URL(p.redirectUri).host
    const hidden = (name: string, value: string | null) =>
      value === null
        ? ''
        : `<input type="hidden" name="${name}" value="${escapeHtml(value)}">`
    return page(
      'Conectar con el gateway de WeFaber',
      `<p>La app en <strong>${escapeHtml(host)}</strong> pide usar tu gateway <strong>${escapeHtml(new URL(origin).host)}</strong>.
       Va a tener los mismos permisos que el token que pegues.</p>
       ${error ? `<p class="error">${escapeHtml(error)}</p>` : ''}
       <form method="post" action="/oauth/authorize" autocomplete="off">
         ${hidden('client_id', p.clientId)}${hidden('redirect_uri', p.redirectUri)}
         ${hidden('code_challenge', p.challenge)}${hidden('code_challenge_method', 'S256')}
         ${hidden('response_type', 'code')}${hidden('state', p.state)}
         <label for="token">Token del gateway</label>
         <input id="token" name="token" type="password" required spellcheck="false" autocomplete="off">
         <button type="submit">Conectar</button>
       </form>`,
      error ? 401 : 200,
    )
  }

  const authorize = async (request: Request) => {
    if (request.method === 'GET') {
      const params = new URL(request.url).searchParams
      const p = readAuthorize((n) => params.get(n))
      return p instanceof Response ? p : consentForm(p)
    }
    if (request.method !== 'POST')
      return new Response(null, {
        status: 405,
        headers: { allow: 'GET, POST' },
      })
    const form = await request.formData().catch(() => null)
    if (!form) return page('No se pudo continuar', 'Formulario inválido.', 400)
    const get = (n: string) => {
      const v = form.get(n)
      return typeof v === 'string' ? v : null
    }
    const p = readAuthorize(get)
    if (p instanceof Response) return p
    if (tooManyFailures())
      return page('Demasiados intentos', 'Probá de nuevo en unos minutos.', 429)
    const token = (get('token') ?? '').trim()
    const hash = sha256Hex(token)
    if (!token || !principal(hash)) {
      failures.push(now())
      return consentForm(
        p,
        'Ese token no es válido, está vencido o fue revocado.',
      )
    }
    const code = randomToken('', 32)
    pruneCodes.run(now())
    insertCode.run(
      sha256Hex(code),
      p.clientId,
      p.redirectUri,
      p.challenge,
      hash,
      now() + CODE_TTL_MS,
    )
    const u = new URL(p.redirectUri)
    u.searchParams.set('code', code)
    if (p.state) u.searchParams.set('state', p.state)
    u.searchParams.set('iss', origin)
    return Response.redirect(u.toString(), 302)
  }

  const issue = (clientId: string, tokenHash: string) => {
    const access = randomToken(OAUTH_ACCESS_PREFIX)
    const refresh = randomToken(REFRESH_PREFIX)
    const t = now()
    prune.run(t)
    insertGrant.run(
      sha256Hex(access),
      sha256Hex(refresh),
      clientId,
      tokenHash,
      t + ACCESS_TTL_MS,
      t + REFRESH_TTL_MS,
      t,
    )
    return json({
      access_token: access,
      token_type: 'Bearer',
      expires_in: ACCESS_TTL_MS / 1000,
      refresh_token: refresh,
    })
  }

  const token = async (request: Request) => {
    if (request.method !== 'POST')
      return new Response(null, { status: 405, headers: { allow: 'POST' } })
    const form = await request.formData().catch(() => null)
    if (!form) return oauthError('invalid_request', 'Expected a form body')
    const get = (n: string) => {
      const v = form.get(n)
      return typeof v === 'string' ? v : ''
    }
    const clientId = get('client_id')
    if (get('grant_type') === 'authorization_code') {
      const row = takeCode.get(sha256Hex(get('code')))
      if (
        !row ||
        row.expires_at <= now() ||
        row.client_id !== clientId ||
        row.redirect_uri !== get('redirect_uri') ||
        s256(get('code_verifier')) !== row.challenge
      )
        return oauthError('invalid_grant', 'The code is invalid or expired')
      if (!principal(row.token_hash))
        return oauthError(
          'invalid_grant',
          'The parent token is no longer valid',
        )
      return issue(row.client_id, row.token_hash)
    }
    if (get('grant_type') === 'refresh_token') {
      const row = takeRefresh.get(sha256Hex(get('refresh_token')))
      if (
        !row ||
        row.refresh_expires <= now() ||
        (clientId && row.client_id !== clientId) ||
        !principal(row.token_hash)
      )
        return oauthError(
          'invalid_grant',
          'The refresh token is invalid or expired',
        )
      return issue(row.client_id, row.token_hash)
    }
    return oauthError(
      'unsupported_grant_type',
      'Use authorization_code or refresh_token',
    )
  }

  return {
    /** The `WWW-Authenticate` value for a 401 on an agent route. */
    challenge: `Bearer resource_metadata="${metadataUrl}"`,
    /** The parent token's principal for an OAuth access token, or `null`. */
    authenticate(bearerToken: string | null): GatewayPrincipal | null {
      if (!bearerToken?.startsWith(OAUTH_ACCESS_PREFIX)) return null
      const row = findAccess.get(sha256Hex(bearerToken))
      if (!row || row.access_expires <= now()) return null
      return principal(row.token_hash)
    },
    /** OAuth routes, or `null` when the path is not one of them. */
    async handle(request: Request): Promise<Response | null> {
      const { pathname } = new URL(request.url)
      if (
        pathname === '/.well-known/oauth-protected-resource' ||
        pathname === '/.well-known/oauth-protected-resource/mcp'
      )
        return protectedResource()
      if (pathname === '/.well-known/oauth-authorization-server')
        return authorizationServer()
      if (pathname === '/oauth/register')
        return request.method === 'POST'
          ? register(request)
          : new Response(null, { status: 405, headers: { allow: 'POST' } })
      if (pathname === '/oauth/authorize') return authorize(request)
      if (pathname === '/oauth/token') return token(request)
      return null
    },
  }
}

export type OAuth = ReturnType<typeof createOAuth>

function page(title: string, body: string, status = 200): Response {
  const html = `<!doctype html>
<html lang="es"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${escapeHtml(title)}</title>
<style>
  :root { color-scheme: light dark; --navy: #0f2854; --blue: #1c4d8d; }
  body { font: 16px/1.5 system-ui, -apple-system, sans-serif; margin: 0; min-height: 100vh;
         display: grid; place-items: center; background: Canvas; color: CanvasText; }
  main { width: min(420px, calc(100vw - 32px)); padding: 28px; border-radius: 20px;
         border: 1px solid color-mix(in srgb, CanvasText 15%, transparent); }
  h1 { font-size: 20px; margin: 0 0 12px; }
  label { display: block; font-weight: 600; margin: 16px 0 6px; }
  input[type=password] { width: 100%; box-sizing: border-box; padding: 10px 12px; border-radius: 12px;
         border: 1px solid color-mix(in srgb, CanvasText 30%, transparent); font: inherit; }
  button { margin-top: 16px; width: 100%; padding: 11px; border: 0; border-radius: 12px;
           background: var(--navy); color: white; font: inherit; font-weight: 600; cursor: pointer; }
  button:hover { background: var(--blue); }
  .error { color: #b42318; }
</style></head>
<body><main><h1>${escapeHtml(title)}</h1>${body}</main></body></html>`
  return new Response(html, {
    status,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'content-security-policy':
        "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
      'referrer-policy': 'no-referrer',
      'x-frame-options': 'DENY',
    },
  })
}
