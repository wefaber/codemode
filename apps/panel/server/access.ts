/**
 * Cloudflare Access in front of the panel does the human login. The origin still checks the JWT Access forwards
 * (`Cf-Access-Jwt-Assertion`, RS256, keys from <team>/cdn-cgi/access/certs), so reaching the origin directly, past
 * Cloudflare, gets nothing.
 */
export type Person = { email: string }

type Jwk = JsonWebKey & { kid?: string }
type Claims = {
  aud?: string | string[]
  iss?: string
  exp?: number
  nbf?: number
  email?: string
}

const KEYS_TTL_MS = 10 * 60 * 1000
const SKEW_S = 60

const b64url = (part: string) =>
  Uint8Array.from(
    atob(
      part
        .replace(/-/g, '+')
        .replace(/_/g, '/')
        .padEnd(Math.ceil(part.length / 4) * 4, '='),
    ),
    (c) => c.charCodeAt(0),
  )

const decodeJson = <T>(part: string): T =>
  JSON.parse(new TextDecoder().decode(b64url(part))) as T

export function createAccessVerifier(opts: {
  teamDomain: string
  aud: string
  fetch?: typeof fetch
  now?: () => number
}) {
  const doFetch = opts.fetch ?? fetch
  const now = opts.now ?? Date.now
  const issuer = `https://${opts.teamDomain}`
  let keys = new Map<string, CryptoKey>()
  let loadedAt = 0

  async function load() {
    const res = await doFetch(`${issuer}/cdn-cgi/access/certs`, {
      signal: AbortSignal.timeout(5_000),
    })
    if (!res.ok) throw new Error(`Access certs answered ${res.status}`)
    const body = (await res.json()) as { keys?: Jwk[] }
    const next = new Map<string, CryptoKey>()
    for (const jwk of body.keys ?? []) {
      if (!jwk.kid || jwk.kty !== 'RSA') continue
      next.set(
        jwk.kid,
        await crypto.subtle.importKey(
          'jwk',
          jwk,
          { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
          false,
          ['verify'],
        ),
      )
    }
    keys = next
    loadedAt = now()
  }

  async function keyFor(kid: string) {
    if (!keys.has(kid) || now() - loadedAt > KEYS_TTL_MS) await load()
    return keys.get(kid)
  }

  /** The person behind the request, or `null` for a missing, forged, expired or foreign token. */
  return async function verify(request: Request): Promise<Person | null> {
    const jwt = request.headers.get('cf-access-jwt-assertion')
    const parts = jwt?.split('.')
    if (!parts || parts.length !== 3) return null
    const [head, body, sig] = parts as [string, string, string]
    try {
      const header = decodeJson<{ alg?: string; kid?: string }>(head)
      if (header.alg !== 'RS256' || !header.kid) return null
      const key = await keyFor(header.kid)
      if (!key) return null
      const ok = await crypto.subtle.verify(
        'RSASSA-PKCS1-v1_5',
        key,
        b64url(sig),
        new TextEncoder().encode(`${head}.${body}`),
      )
      if (!ok) return null
      const claims = decodeJson<Claims>(body)
      const t = now() / 1000
      const auds = Array.isArray(claims.aud) ? claims.aud : [claims.aud]
      if (!auds.includes(opts.aud) || claims.iss !== issuer) return null
      if (typeof claims.exp !== 'number' || claims.exp + SKEW_S < t) return null
      if (typeof claims.nbf === 'number' && claims.nbf - SKEW_S > t) return null
      if (typeof claims.email !== 'string' || claims.email === '') return null
      return { email: claims.email }
    } catch {
      return null
    }
  }
}
