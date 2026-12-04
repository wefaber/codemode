import { describe, expect, test } from 'bun:test'
import { createAccessVerifier } from './access.ts'

const TEAM = 'wefaber.cloudflareaccess.com'
const AUD = 'a'.repeat(64)
const NOW = 1_800_000_000_000

const b64url = (data: Uint8Array | string) =>
  Buffer.from(data)
    .toString('base64')
    .replace(/=+$/, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')

async function keyPair() {
  return crypto.subtle.generateKey(
    {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256',
    },
    true,
    ['sign', 'verify'],
  )
}

async function sign(
  key: CryptoKey,
  claims: Record<string, unknown>,
  header: Record<string, unknown> = { alg: 'RS256', kid: 'k1' },
) {
  const head = b64url(JSON.stringify(header))
  const body = b64url(JSON.stringify(claims))
  const sig = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    key,
    new TextEncoder().encode(`${head}.${body}`),
  )
  return `${head}.${body}.${b64url(new Uint8Array(sig))}`
}

const claims = (over: Record<string, unknown> = {}) => ({
  aud: [AUD],
  iss: `https://${TEAM}`,
  exp: NOW / 1000 + 300,
  nbf: NOW / 1000 - 10,
  email: 'faku@wefaber.net',
  ...over,
})

async function setup() {
  const pair = await keyPair()
  const jwk = {
    ...(await crypto.subtle.exportKey('jwk', pair.publicKey)),
    kid: 'k1',
  }
  const fetched: string[] = []
  const verify = createAccessVerifier({
    teamDomain: TEAM,
    aud: AUD,
    now: () => NOW,
    fetch: (async (url: string | URL | Request) => {
      fetched.push(String(url))
      return Response.json({ keys: [jwk] })
    }) as typeof fetch,
  })
  const ask = (jwt?: string) =>
    verify(
      new Request(
        'https://codemode.wefaber.net/graphql',
        jwt ? { headers: { 'cf-access-jwt-assertion': jwt } } : {},
      ),
    )
  return { pair, verify, ask, fetched }
}

describe('Cloudflare Access at the origin', () => {
  test('a valid token names the person; keys come from the team and are cached', async () => {
    const s = await setup()
    expect(await s.ask(await sign(s.pair.privateKey, claims()))).toEqual({
      email: 'faku@wefaber.net',
    })
    await s.ask(await sign(s.pair.privateKey, claims()))
    expect(s.fetched).toEqual([`https://${TEAM}/cdn-cgi/access/certs`])
  })

  test('missing, foreign, expired or forged tokens are refused', async () => {
    const s = await setup()
    const other = await keyPair()
    const refused = [
      undefined,
      'not.a.jwt',
      await sign(s.pair.privateKey, claims({ aud: ['other-app'] })),
      await sign(
        s.pair.privateKey,
        claims({ iss: 'https://evil.cloudflareaccess.com' }),
      ),
      await sign(s.pair.privateKey, claims({ exp: NOW / 1000 - 120 })),
      await sign(s.pair.privateKey, claims({ nbf: NOW / 1000 + 600 })),
      await sign(s.pair.privateKey, claims({ email: '' })),
      await sign(other.privateKey, claims()),
      await sign(s.pair.privateKey, claims(), { alg: 'none', kid: 'k1' }),
      await sign(s.pair.privateKey, claims(), { alg: 'RS256', kid: 'unknown' }),
    ]
    for (const jwt of refused) expect(await s.ask(jwt)).toBeNull()
  })
})
