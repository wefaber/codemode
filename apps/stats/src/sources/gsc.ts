import { createSign } from 'node:crypto'
import type { Range } from '../range.ts'
import { SourceError, statusError } from './errors.ts'
import type { SearchDay, SearchRow, SearchSource } from './search-types.ts'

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

type GscState = {
  account: ServiceAccount
  doFetch: typeof fetch
  timeoutMs: number
  now: () => number
  token: { value: string; expires: number } | null
}

function signAssertion(state: GscState): string {
  const iat = Math.floor(state.now() / 1000)
  const head = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))
  const claims = b64url(
    JSON.stringify({
      iss: state.account.client_email,
      scope: SCOPE,
      aud: TOKEN_URL,
      iat,
      exp: iat + 3600,
    }),
  )
  const signer = createSign('RSA-SHA256')
  signer.update(`${head}.${claims}`)
  const sig = signer.sign(state.account.private_key).toString('base64url')
  return `${head}.${claims}.${sig}`
}

async function requestToken(state: GscState): Promise<string> {
  const res = await state.doFetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: signAssertion(state),
    }),
    signal: AbortSignal.timeout(state.timeoutMs),
  })
  if (!res.ok) throw statusError(res.status)
  const body = (await res.json()) as {
    access_token?: string
    expires_in?: number
  }
  if (typeof body.access_token !== 'string')
    throw new SourceError('bad_response')
  state.token = {
    value: body.access_token,
    expires: state.now() + (body.expires_in ?? 3600) * 1000,
  }
  return state.token.value
}

async function accessToken(state: GscState): Promise<string> {
  if (state.token && state.token.expires - 60_000 > state.now())
    return state.token.value
  return requestToken(state)
}

function numericField(r: Record<string, unknown>, k: string): number {
  const v = r[k]
  if (typeof v !== 'number' || !Number.isFinite(v))
    throw new SourceError('bad_response')
  return v
}

type QueryRow = { keys: string[]; row: Omit<SearchRow, 'key'> }

function queryRow(r: Record<string, unknown>): QueryRow {
  const keys = r.keys
  if (!Array.isArray(keys) || keys.some((k) => typeof k !== 'string'))
    throw new SourceError('bad_response')
  return {
    keys: keys as string[],
    row: {
      clicks: numericField(r, 'clicks'),
      impressions: numericField(r, 'impressions'),
      ctr: numericField(r, 'ctr'),
      position: numericField(r, 'position'),
    },
  }
}

async function query(
  state: GscState,
  property: string,
  body: Record<string, unknown>,
): Promise<QueryRow[]> {
  const res = await state.doFetch(
    `${API}/${encodeURIComponent(property)}/searchAnalytics/query`,
    {
      method: 'POST',
      headers: {
        authorization: `Bearer ${await accessToken(state)}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(state.timeoutMs),
    },
  )
  if (!res.ok) throw statusError(res.status)
  const json = (await res.json()) as { rows?: unknown }
  if (json.rows === undefined) return []
  if (!Array.isArray(json.rows)) throw new SourceError('bad_response')
  return json.rows.map((r: Record<string, unknown>) => queryRow(r))
}

const rangeBody = (range: Range, dimensions: string[], rowLimit: number) => ({
  startDate: range.from,
  endDate: range.to,
  dimensions,
  rowLimit,
})

async function dailyRows(
  state: GscState,
  property: string,
  range: Range,
): Promise<SearchDay[]> {
  const rows = await query(state, property, rangeBody(range, ['date'], 500))
  return rows
    .map(({ keys, row }) => ({ date: keys[0]!, ...row }))
    .sort((a, b) => (a.date < b.date ? -1 : 1))
}

async function topRows(
  state: GscState,
  property: string,
  range: Range,
  dimension: 'query' | 'page',
  limit: number,
): Promise<SearchRow[]> {
  const rows = await query(
    state,
    property,
    rangeBody(range, [dimension], limit),
  )
  return rows.map(({ keys, row }) => ({ key: keys[0]!, ...row }))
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
  const state: GscState = {
    account: opts.account,
    doFetch: opts.fetch ?? fetch,
    timeoutMs: opts.timeoutMs ?? 6_000,
    now: opts.now ?? Date.now,
    token: null,
  }
  return {
    daily: (property, range) => dailyRows(state, property, range),
    top: (property, range, dimension, limit) =>
      topRows(state, property, range, dimension, limit),
  }
}
