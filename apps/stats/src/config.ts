import { readFileSync } from 'node:fs'
import { parseServiceAccount, type ServiceAccount } from './sources/gsc.ts'

/**
 * Everything comes from the environment (`~/deploy/env/stats.env` on the VPS) plus the sites file, which holds no
 * secrets. Secrets are never logged, never echoed back in errors, and never committed.
 */
export type Listen = { unix: string } | { hostname: string; port: number }

export type Site = {
  id: string
  name: string
  url: string
  gsc: { property: string } | null
  cloudflare: { zoneTag: string; host: string | null } | null
  /** The product's stats endpoint; `token` is read from the env var the sites file names. */
  product: { url: string; token: string | null; tokenEnv: string } | null
}

export type Config = {
  listen: Listen
  gatewaySecret: string
  /** sha256 of the gateway tokens allowed to use this product. Empty means nobody: fails closed. */
  allowedTokens: Set<string>
  sites: Site[]
  gscAccount: ServiceAccount | null
  cloudflareToken: string | null
}

function parseListen(raw: string): Listen {
  if (raw.startsWith('unix:')) {
    const path = raw.slice(5)
    if (!path.startsWith('/'))
      throw new Error('STATS_LISTEN unix: needs an absolute path')
    return { unix: path }
  }
  const m = /^(.+):(\d+)$/.exec(raw)
  const port = m ? Number(m[2]) : NaN
  if (!m || !Number.isInteger(port) || port < 1 || port > 65_535)
    throw new Error('STATS_LISTEN must be host:port or unix:/path.sock')
  return { hostname: m[1]!.replace(/^\[|\]$/g, ''), port }
}

const SITE_ID = /^[a-z0-9][a-z0-9-]{0,39}$/
const ENV_NAME = /^STATS_SOURCE_TOKEN_[A-Z0-9_]+$/
const ZONE_TAG = /^[0-9a-f]{32}$/
const HOST = /^[a-z0-9.-]+$/

function httpsUrl(value: unknown, where: string): string {
  if (typeof value !== 'string') throw new Error(`${where}: url is missing`)
  let u: URL
  try {
    u = new URL(value)
  } catch {
    throw new Error(`${where}: url is not valid`)
  }
  if (u.protocol !== 'https:') throw new Error(`${where}: url must be https`)
  return u.toString()
}

function parseSiteId(
  s: Record<string, unknown>,
  where: string,
  seen: Set<string>,
): string {
  const id = s?.id
  if (typeof id !== 'string' || !SITE_ID.test(id))
    throw new Error(`${where}: id must be lowercase letters, digits or -`)
  if (seen.has(id)) throw new Error(`${where}: duplicate id "${id}"`)
  seen.add(id)
  return id
}

function parseGscField(s: Record<string, unknown>, where: string) {
  const gsc = s.gsc as Record<string, unknown> | undefined
  if (gsc && (typeof gsc.property !== 'string' || !gsc.property))
    throw new Error(`${where}: gsc.property is missing`)
  return gsc ? { property: gsc.property as string } : null
}

function parseCloudflareField(s: Record<string, unknown>, where: string) {
  const cf = s.cloudflare as Record<string, unknown> | undefined
  if (cf && (typeof cf.zoneTag !== 'string' || !ZONE_TAG.test(cf.zoneTag)))
    throw new Error(`${where}: cloudflare.zoneTag must be the 32-char zone id`)
  if (cf?.host !== undefined && cf.host !== null)
    if (typeof cf.host !== 'string' || !HOST.test(cf.host))
      throw new Error(`${where}: cloudflare.host must be a bare hostname`)
  if (!cf) return null
  return {
    zoneTag: cf.zoneTag as string,
    host: (cf.host as string | undefined) ?? null,
  }
}

function parseProductField(
  s: Record<string, unknown>,
  where: string,
  env: Record<string, string | undefined>,
) {
  const product = s.product as Record<string, unknown> | undefined
  if (
    product &&
    (typeof product.tokenEnv !== 'string' || !ENV_NAME.test(product.tokenEnv))
  )
    throw new Error(
      `${where}: product.tokenEnv must look like STATS_SOURCE_TOKEN_<NAME>`,
    )
  if (!product) return null
  return {
    url: httpsUrl(product.url, `${where}.product`),
    tokenEnv: product.tokenEnv as string,
    token: env[product.tokenEnv as string]?.trim() || null,
  }
}

function parseSiteRecord(
  s: Record<string, unknown>,
  i: number,
  env: Record<string, string | undefined>,
  seen: Set<string>,
): Site {
  const where = `sites[${i}]`
  const id = parseSiteId(s, where, seen)
  return {
    id,
    name: typeof s.name === 'string' && s.name ? s.name : id,
    url: httpsUrl(s.url, where),
    gsc: parseGscField(s, where),
    cloudflare: parseCloudflareField(s, where),
    product: parseProductField(s, where, env),
  }
}

/** Validates the sites file. Product tokens are looked up by the env var name it gives, never stored in it. */
export function parseSites(
  raw: string,
  env: Record<string, string | undefined>,
): Site[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new Error('sites file is not valid JSON')
  }
  const list = (parsed as { sites?: unknown })?.sites
  if (!Array.isArray(list)) throw new Error('sites file needs a "sites" array')
  const seen = new Set<string>()
  return list.map((s: Record<string, unknown>, i) =>
    parseSiteRecord(s, i, env, seen),
  )
}

export function loadConfig(
  env: Record<string, string | undefined> = process.env,
  read: (path: string) => string = (p) => readFileSync(p, 'utf8'),
): Config {
  const need = (key: string) => {
    const v = env[key]?.trim()
    if (!v) throw new Error(`${key} is not set`)
    return v
  }
  const gatewaySecret = need('WCM_GATEWAY_SECRET')
  if (gatewaySecret.length < 32)
    throw new Error('WCM_GATEWAY_SECRET must be at least 32 characters')
  const allowedTokens = new Set(
    (env.STATS_ALLOWED_TOKENS ?? '')
      .split(',')
      .map((t) => t.trim().toLowerCase())
      .filter(Boolean),
  )
  for (const t of allowedTokens)
    if (!/^[0-9a-f]{64}$/.test(t))
      throw new Error(
        'STATS_ALLOWED_TOKENS takes sha256 hex hashes, comma-separated',
      )

  const saFile = env.GSC_SERVICE_ACCOUNT_FILE?.trim()
  const saJson = env.GSC_SERVICE_ACCOUNT_JSON?.trim()
  const gscAccount = saFile
    ? parseServiceAccount(read(saFile))
    : saJson
      ? parseServiceAccount(saJson)
      : null

  return {
    listen: parseListen(
      env.STATS_LISTEN?.trim() || 'unix:/run/wefaber/stats.sock',
    ),
    gatewaySecret,
    allowedTokens,
    sites: parseSites(
      read(env.STATS_SITES_FILE?.trim() || './sites.json'),
      env,
    ),
    gscAccount,
    cloudflareToken: env.CLOUDFLARE_API_TOKEN?.trim() || null,
  }
}
