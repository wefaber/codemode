import { describe, expect, test } from 'bun:test'
import { createQuickJsSandbox } from '@wefaber/codemode-sandbox-quickjs'
import type { GatewayConfig } from './config.ts'
import { openDb } from './db.ts'
import { createGateway } from './gateway.ts'

const ORIGIN = 'https://mcp.example.test'
const CALLBACK = 'https://claude.ai/api/mcp/auth_callback'

function setup(opts: { publicUrl?: string } = { publicUrl: ORIGIN }) {
  let clock = 1_800_000_000_000
  const config: GatewayConfig = {
    port: 0,
    dbPath: ':memory:',
    secret: 'g'.repeat(40),
    runTimeoutMs: 15_000,
    productTimeoutMs: 10_000,
    perMinute: 60,
    callsPerMinute: 600,
    maxBytesPerDay: 10 * 1024 * 1024,
    ...(opts.publicUrl ? { publicUrl: opts.publicUrl } : {}),
  }
  const gateway = createGateway({
    db: openDb(':memory:'),
    config,
    sandbox: createQuickJsSandbox(),
    now: () => clock,
  })
  const { token } = gateway.tokens.create({
    label: 'claude',
    scopes: ['note:read'],
  })
  const call = (path: string, init?: RequestInit) =>
    gateway.handler(new Request(`${ORIGIN}${path}`, init))
  return {
    gateway,
    token,
    call,
    advance: (ms: number) => {
      clock += ms
    },
  }
}

const verifier = 'v'.repeat(64)
const challenge = new Bun.CryptoHasher('sha256')
  .update(verifier)
  .digest('base64url')

async function register(call: ReturnType<typeof setup>['call']) {
  const res = await call('/oauth/register', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ redirect_uris: [CALLBACK], client_name: 'Claude' }),
  })
  expect(res.status).toBe(201)
  return ((await res.json()) as { client_id: string }).client_id
}

function authorizeForm(
  clientId: string,
  token: string,
  extra: Record<string, string> = {},
) {
  return new URLSearchParams({
    client_id: clientId,
    redirect_uri: CALLBACK,
    response_type: 'code',
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state: 'st',
    token,
    ...extra,
  })
}

async function codeFor(s: ReturnType<typeof setup>, clientId: string) {
  const res = await s.call('/oauth/authorize', {
    method: 'POST',
    body: authorizeForm(clientId, s.token),
  })
  expect(res.status).toBe(302)
  const to = new URL(res.headers.get('location')!)
  expect(to.origin + to.pathname).toBe(CALLBACK)
  expect(to.searchParams.get('state')).toBe('st')
  return to.searchParams.get('code')!
}

async function exchange(
  s: ReturnType<typeof setup>,
  body: Record<string, string>,
) {
  return s.call('/oauth/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(body),
  })
}

const initialize = JSON.stringify({
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 't', version: '1' },
  },
})

describe('OAuth front door', () => {
  test('is off without WCM_PUBLIC_URL: no metadata, plain Bearer challenge', async () => {
    const s = setup({})
    expect(
      (await s.call('/.well-known/oauth-authorization-server')).status,
    ).toBe(404)
    const res = await s.call('/mcp', { method: 'POST', body: initialize })
    expect(res.status).toBe(401)
    expect(res.headers.get('www-authenticate')).toBe('Bearer')
  })

  test('401 on /mcp points at the protected resource metadata', async () => {
    const s = setup()
    const res = await s.call('/mcp', { method: 'POST', body: initialize })
    expect(res.status).toBe(401)
    expect(res.headers.get('www-authenticate')).toBe(
      `Bearer resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource"`,
    )
    const meta = (await (
      await s.call('/.well-known/oauth-protected-resource')
    ).json()) as {
      resource: string
      authorization_servers: string[]
    }
    expect(meta.resource).toBe(`${ORIGIN}/mcp`)
    expect(meta.authorization_servers).toEqual([ORIGIN])
    const as = (await (
      await s.call('/.well-known/oauth-authorization-server')
    ).json()) as Record<string, unknown>
    expect(as.code_challenge_methods_supported).toEqual(['S256'])
    expect(as.registration_endpoint).toBe(`${ORIGIN}/oauth/register`)
  })

  test('registration refuses redirects outside the allowlist', async () => {
    const s = setup()
    const res = await s.call('/oauth/register', {
      method: 'POST',
      body: JSON.stringify({ redirect_uris: ['https://evil.test/cb'] }),
    })
    expect(res.status).toBe(400)
    const loop = await s.call('/oauth/register', {
      method: 'POST',
      body: JSON.stringify({
        redirect_uris: ['http://localhost:3118/callback'],
      }),
    })
    expect(loop.status).toBe(201)
  })

  test('full flow: paste token, code + PKCE, access token works on /mcp, refresh rotates', async () => {
    const s = setup()
    const clientId = await register(s.call)
    const page = await s.call(
      `/oauth/authorize?${new URLSearchParams({
        client_id: clientId,
        redirect_uri: CALLBACK,
        response_type: 'code',
        code_challenge: challenge,
        code_challenge_method: 'S256',
        state: 'st',
      })}`,
    )
    expect(page.status).toBe(200)
    const html = await page.text()
    expect(html).toContain('claude.ai')
    expect(page.headers.get('content-security-policy')).toContain(
      "frame-ancestors 'none'",
    )

    const code = await codeFor(s, clientId)
    const tokenRes = await exchange(s, {
      grant_type: 'authorization_code',
      code,
      client_id: clientId,
      redirect_uri: CALLBACK,
      code_verifier: verifier,
    })
    expect(tokenRes.status).toBe(200)
    const tokens = (await tokenRes.json()) as {
      access_token: string
      refresh_token: string
    }
    expect(tokens.access_token.startsWith('wcm_oat_')).toBe(true)

    const ok = await s.call('/mcp', {
      method: 'POST',
      headers: { authorization: `Bearer ${tokens.access_token}` },
      body: initialize,
    })
    expect(ok.status).toBe(200)

    // The code is single use.
    const again = await exchange(s, {
      grant_type: 'authorization_code',
      code,
      client_id: clientId,
      redirect_uri: CALLBACK,
      code_verifier: verifier,
    })
    expect(((await again.json()) as { error: string }).error).toBe(
      'invalid_grant',
    )

    const refreshed = await exchange(s, {
      grant_type: 'refresh_token',
      refresh_token: tokens.refresh_token,
      client_id: clientId,
    })
    expect(refreshed.status).toBe(200)
    const next = (await refreshed.json()) as {
      access_token: string
      refresh_token: string
    }
    expect(next.refresh_token).not.toBe(tokens.refresh_token)
    // The old refresh token and access token are gone with the rotation.
    const reuse = await exchange(s, {
      grant_type: 'refresh_token',
      refresh_token: tokens.refresh_token,
    })
    expect(reuse.status).toBe(400)
    const old = await s.call('/catalog', {
      headers: { authorization: `Bearer ${tokens.access_token}` },
    })
    expect(old.status).toBe(401)
  })

  test('wrong PKCE verifier and wrong token are refused', async () => {
    const s = setup()
    const clientId = await register(s.call)
    const bad = await s.call('/oauth/authorize', {
      method: 'POST',
      body: authorizeForm(clientId, 'wcm_gateway_nope'),
    })
    expect(bad.status).toBe(401)
    const code = await codeFor(s, clientId)
    const res = await exchange(s, {
      grant_type: 'authorization_code',
      code,
      client_id: clientId,
      redirect_uri: CALLBACK,
      code_verifier: 'w'.repeat(64),
    })
    expect(((await res.json()) as { error: string }).error).toBe(
      'invalid_grant',
    )
  })

  test('revoking the parent token revokes the OAuth access, and access tokens expire', async () => {
    const s = setup()
    const clientId = await register(s.call)
    const code = await codeFor(s, clientId)
    const { access_token } = (await (
      await exchange(s, {
        grant_type: 'authorization_code',
        code,
        client_id: clientId,
        redirect_uri: CALLBACK,
        code_verifier: verifier,
      })
    ).json()) as { access_token: string }
    const catalog = () =>
      s.call('/catalog', {
        headers: { authorization: `Bearer ${access_token}` },
      })
    expect((await catalog()).status).toBe(200)
    s.advance(61 * 60_000)
    expect((await catalog()).status).toBe(401)

    const code2 = await codeFor(s, clientId)
    const second = (await (
      await exchange(s, {
        grant_type: 'authorization_code',
        code: code2,
        client_id: clientId,
        redirect_uri: CALLBACK,
        code_verifier: verifier,
      })
    ).json()) as { access_token: string }
    const hash = s.gateway.tokens.list()[0]!.hash
    s.gateway.tokens.revoke(hash.slice(0, 8))
    const res = await s.call('/catalog', {
      headers: { authorization: `Bearer ${second.access_token}` },
    })
    expect(res.status).toBe(401)
  })

  test('a mismatched redirect never redirects', async () => {
    const s = setup()
    const clientId = await register(s.call)
    const res = await s.call(
      `/oauth/authorize?${new URLSearchParams({
        client_id: clientId,
        redirect_uri: 'https://evil.test/cb',
        response_type: 'code',
        code_challenge: challenge,
        code_challenge_method: 'S256',
      })}`,
    )
    expect(res.status).toBe(400)
    expect(res.headers.get('location')).toBeNull()
  })
})
