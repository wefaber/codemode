/** Runtime settings of the gateway. Secrets come from the environment, never from the repo. */
export type GatewayConfig = {
  port: number
  dbPath: string
  /** HMAC key of the identity the gateway forwards to products (`WCM_GATEWAY_SECRET`). */
  secret: string
  /** Wall-clock deadline of one run; it must leave room for the product calls inside it. */
  runTimeoutMs: number
  /** Deadline of one call to a product. */
  productTimeoutMs: number
  /** Runs per minute per token. */
  perMinute: number
  /** Calls to products per minute per token, across all its runs (SPEC §8). */
  callsPerMinute: number
  /** Result bytes per day per token (SPEC §8: global budget at the gateway). */
  maxBytesPerDay: number
  /** `WCM_ADMIN_SOCKET`: unix socket that serves only `/admin/*` for the panel (D6). Unset: loopback TCP only. */
  adminSocket?: string
  /**
   * `WCM_PUBLIC_URL` (e.g. `https://mcp.wefaber.net`): turns on the OAuth front door (`oauth.ts`) for connectors
   * that cannot send a fixed bearer header. Unset: bearer tokens only, as before.
   */
  publicUrl?: string
  /** `WCM_OAUTH_REDIRECTS`: comma-separated exact redirect URIs accepted besides the Claude callbacks and loopback. */
  oauthRedirects?: string[]
}

type Env = Record<string, string | undefined>

export function defaultDbPath(env: Env = process.env): string {
  return env.WCM_GATEWAY_DB ?? './gateway.sqlite'
}

function int(env: Env, name: string, fallback: number): number {
  const raw = env[name]
  if (raw === undefined || raw === '') return fallback
  const n = Number(raw)
  if (!Number.isInteger(n) || n <= 0)
    throw new Error(`${name} must be a positive integer`)
  return n
}

export function loadConfig(env: Env = process.env): GatewayConfig {
  const secret = env.WCM_GATEWAY_SECRET ?? ''
  if (secret.length < 32)
    throw new Error('WCM_GATEWAY_SECRET must be at least 32 characters')
  return {
    port: int(env, 'PORT', 4171),
    dbPath: defaultDbPath(env),
    secret,
    runTimeoutMs: int(env, 'WCM_RUN_TIMEOUT_MS', 15_000),
    productTimeoutMs: int(env, 'WCM_PRODUCT_TIMEOUT_MS', 10_000),
    perMinute: int(env, 'WCM_RUNS_PER_MINUTE', 60),
    callsPerMinute: int(env, 'WCM_CALLS_PER_MINUTE', 600),
    maxBytesPerDay: int(env, 'WCM_MAX_BYTES_PER_DAY', 10 * 1024 * 1024),
    ...(env.WCM_ADMIN_SOCKET ? { adminSocket: env.WCM_ADMIN_SOCKET } : {}),
    ...(env.WCM_PUBLIC_URL ? { publicUrl: publicUrl(env.WCM_PUBLIC_URL) } : {}),
    ...(env.WCM_OAUTH_REDIRECTS
      ? {
          oauthRedirects: env.WCM_OAUTH_REDIRECTS.split(',')
            .map((u) => u.trim())
            .filter(Boolean),
        }
      : {}),
  }
}

function publicUrl(raw: string): string {
  const url = new URL(raw)
  if (
    url.protocol !== 'https:' &&
    url.hostname !== '127.0.0.1' &&
    url.hostname !== 'localhost'
  )
    throw new Error('WCM_PUBLIC_URL must be https')
  if (url.pathname !== '/' || url.search || url.hash)
    throw new Error('WCM_PUBLIC_URL must be an origin, without a path')
  return url.origin
}
