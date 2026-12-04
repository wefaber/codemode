/** Runtime settings of the panel. The admin token comes from the environment (~/deploy/env/), never from the repo. */
export type Listen = { unix: string } | { hostname: string; port: number }

export type PanelConfig = {
  /** `PANEL_LISTEN`: `127.0.0.1:4195` in development, `unix:/run/wefaber/codemode-panel-<slot>.sock` on the VPS. */
  listen: Listen
  /** Where people open the panel (`PANEL_PUBLIC_URL`, https://codemode.wefaber.net on the VPS). Only for logs and links. */
  publicUrl: string
  /**
   * The gateway's admin entry (`WCM_ADMIN_URL`), ending in `/admin`: `http://unix:<socket>:/admin` (nginx notation)
   * or a loopback `http://127.0.0.1:<port>/admin` for development.
   */
  gateway: { socket: string | null; baseUrl: string }
  /** `wcm_admin_…`: sent only to the gateway, never to the browser. */
  adminToken: string
  /** Cloudflare Access: every /graphql request must carry a JWT for this team and application. */
  access:
    | { mode: 'cloudflare'; teamDomain: string; aud: string }
    | { mode: 'dev' }
  version: string
}

type Env = Record<string, string | undefined>

const UNIX_URL = /^http:\/\/unix:(\/[^:]+):(\/.*)$/

/** `unix:/path.sock` or `host:port`. */
export function parseListen(raw: string): Listen {
  if (raw.startsWith('unix:')) {
    const path = raw.slice(5)
    if (!path.startsWith('/') && !/^[A-Za-z]:[\\/]/.test(path))
      throw new Error('PANEL_LISTEN unix: needs an absolute path')
    return { unix: path }
  }
  const m = /^(.+):(\d+)$/.exec(raw)
  const port = m ? Number(m[2]) : NaN
  if (!m || !Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error('PANEL_LISTEN must be host:port or unix:/path.sock')
  return { hostname: m[1]!.replace(/^\[|\]$/g, ''), port }
}

/** `http://unix:/run/x.sock:/admin` or `http://127.0.0.1:4171/admin`; a non-loopback host is refused. */
export function parseAdminUrl(raw: string): PanelConfig['gateway'] {
  const trimmed = raw.replace(/\/+$/, '')
  const unix = UNIX_URL.exec(trimmed)
  if (unix) return { socket: unix[1]!, baseUrl: `http://localhost${unix[2]}` }
  let url: URL
  try {
    url = new URL(trimmed)
  } catch {
    throw new Error('WCM_ADMIN_URL is not a URL')
  }
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname))
    throw new Error(
      'WCM_ADMIN_URL must be a unix socket or a loopback address: /admin only answers there',
    )
  return { socket: null, baseUrl: trimmed }
}

export function loadConfig(env: Env, version: string): PanelConfig {
  const adminToken = env.WCM_ADMIN_TOKEN ?? ''
  if (!/^wcm_admin_[0-9a-f]{64}$/.test(adminToken))
    throw new Error(
      'WCM_ADMIN_TOKEN must be a wcm_admin_ token (bun apps/gateway/src/cli.ts token admin-create)',
    )
  const teamDomain = env.CF_ACCESS_TEAM_DOMAIN ?? ''
  const aud = env.CF_ACCESS_AUD ?? ''
  let access: PanelConfig['access']
  if (teamDomain && aud) {
    if (!/^[a-z0-9-]+\.cloudflareaccess\.com$/.test(teamDomain))
      throw new Error(
        'CF_ACCESS_TEAM_DOMAIN must look like <team>.cloudflareaccess.com',
      )
    access = { mode: 'cloudflare', teamDomain, aud }
  } else if (env.PANEL_DEV_NO_ACCESS === '1') {
    access = { mode: 'dev' }
  } else {
    // Fail closed: without Access the panel would trust anyone who reaches the origin.
    throw new Error(
      'Set CF_ACCESS_TEAM_DOMAIN and CF_ACCESS_AUD (or PANEL_DEV_NO_ACCESS=1 for local development only)',
    )
  }
  return {
    listen: parseListen(env.PANEL_LISTEN ?? '127.0.0.1:4195'),
    publicUrl: (env.PANEL_PUBLIC_URL ?? 'https://codemode.wefaber.net').replace(
      /\/+$/,
      '',
    ),
    gateway: parseAdminUrl(
      env.WCM_ADMIN_URL ??
        'http://unix:/run/wefaber/codemode-gateway.sock:/admin',
    ),
    adminToken,
    access,
    version,
  }
}
