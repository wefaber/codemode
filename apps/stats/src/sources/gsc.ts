import { createSign } from 'node:crypto'
import {
  SourceError,
  statusError,
  type SearchDay,
  type SearchRow,
  type SearchSource,
} from './types.ts'

export type ServiceAccount = { client_email: string; private_key: string }

const TOKEN_URL = 'https://oauth2.googleapis.com/token'
const API = 'https://searchconsole.googleapis.com/webmasters/v3/sites'
const SCOPE = 'https://www.googleapis.com/auth/webmasters.readonly'

const b64url = (data: string | Buffer) =>
  Buffer.from(data).toString('base64url')

/** Parses a service account key file. Throws without echoing the content. */
export function parseServiceAccount(raw: string): ServiceAccount {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new Error('GSC service account is not valid JSON')
  }
  const sa = parsed as Partial<ServiceAccount>
  if (typeof sa.client_email !== 'string' || typeof sa.private_key !== 'string')
    throw new Error('GSC service account needs client_email and private_key')
  return { client_email: sa.client_email, private_key: sa.private_key }
}

/**
 * Search Console through a service account (JWT bearer grant, read-only scope). The access token is reused until a
 * minute before it expires. Each request has its own timeout so one slow call can't eat the whole run.
 */
export function createGscSource(opts: {
  account: ServiceAccount
  fetch?: typeof fetch
  timeoutMs?: number
  now?: () => number
}): SearchSource {
  const doFetch = opts.fetch ?? fetch
  const timeoutMs = opts.timeoutMs ?? 6_000
  const now = opts.now ?? Date.now
  let token: { value: string; expires: number } | null = null

  async function accessToken(): Promise<string> {
    if (token && token.expires - 60_000 > now()) return token.value
    const iat = Math.floor(now() / 1000)
    const head = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))
    const claims = b64url(
      JSON.stringify({
        iss: opts.account.client_email,
        scope: SCOPE,
        aud: TOKEN_URL,
        iat,
        exp: iat + 3600,
      }),
    )
    const signer = createSign('RSA-SHA256')
    signer.update(`${head}.${claims}`)
    const sig = signer.sign(opts.account.private_key).toString('base64url')
    const res = await doFetch(TOKEN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion: `${head}.${claims}.${sig}`,
      }),
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (!res.ok) throw statusError(res.status)
    const body = (await res.json()) as {
      access_token?: string
      expires_in?: number
    }
    if (typeof body.access_token !== 'string')
      throw new SourceError('bad_response')
    token = {
      value: body.access_token,
      expires: now() + (body.expires_in ?? 3600) * 1000,
    }
    return token.value
  }

  async function query(
    property: string,
    body: Record<string, unknown>,
  ): Promise<{ keys: string[]; row: Omit<SearchRow, 'key'> }[]> {
    const res = await doFetch(
      `${API}/${encodeURIComponent(property)}/searchAnalytics/query`,
      {
        method: 'POST',
        headers: {
          authorization: `Bearer ${await accessToken()}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      },
    )
    if (!res.ok) throw statusError(res.status)
    const json = (await res.json()) as { rows?: unknown }
    if (json.rows === undefined) return []
    if (!Array.isArray(json.rows)) throw new SourceError('bad_response')
    return json.rows.map((r: Record<string, unknown>) => {
      const num = (k: string) => {
        const v = r[k]
        if (typeof v !== 'number' || !Number.isFinite(v))
          throw new SourceError('bad_response')
        return v
      }
      const keys = r.keys
      if (!Array.isArray(keys) || keys.some((k) => typeof k !== 'string'))
        throw new SourceError('bad_response')
      return {
        keys: keys as string[],
        row: {
          clicks: num('clicks'),
          impressions: num('impressions'),
          ctr: num('ctr'),
          position: num('position'),
        },
      }
    })
  }

  return {
    async daily(property, range): Promise<SearchDay[]> {
      const rows = await query(property, {
        startDate: range.from,
        endDate: range.to,
        dimensions: ['date'],
        rowLimit: 500,
      })
      return rows
        .map(({ keys, row }) => ({ date: keys[0]!, ...row }))
        .sort((a, b) => (a.date < b.date ? -1 : 1))
    },
    async top(property, range, dimension, limit): Promise<SearchRow[]> {
      const rows = await query(property, {
        startDate: range.from,
        endDate: range.to,
        dimensions: [dimension],
        rowLimit: limit,
      })
      return rows.map(({ keys, row }) => ({ key: keys[0]!, ...row }))
    },
  }
}
