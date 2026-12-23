import { GraphQLError } from 'graphql'

/**
 * The panel's only way to the gateway's data: the gateway's `/admin/*` JSON, over its admin unix socket on the VPS
 * (`WCM_ADMIN_SOCKET`, paso 7) or loopback TCP in development. The panel never opens the gateway's SQLite, so the
 * gateway stays its only writer, and every mutation goes through the same code as the CLI.
 */
export type GatewayClient = {
  get<T>(
    path: string,
    query?: Record<string, string | number | undefined>,
  ): Promise<T>
  post<T>(path: string, body: unknown): Promise<T>
}

type Reply = {
  ok: boolean
  error?: { code: string; message: string; details?: unknown }
}

type ClientOptions = {
  /** Ends in `/admin`. */
  baseUrl: string
  /** Unix socket of the gateway's admin listener; `null` for a loopback TCP address. */
  socket: string | null
  token: string
  fetch?: typeof fetch
  onError?: (err: unknown, where: string) => void
}

type Call = {
  opts: ClientOptions
  doFetch: typeof fetch
  onError: (err: unknown, where: string) => void
}

const refused = (status: number, body: (Reply & unknown) | null) => {
  if (status === 401 || !body?.error)
    return new GraphQLError(
      'El gateway no acepta al panel (token admin o acceso por loopback). El detalle quedó en el log.',
      { extensions: { code: 'GATEWAY_REFUSED' } },
    )
  return new GraphQLError(body.error.message, {
    extensions: {
      code: body.error.code,
      ...(body.error.details === undefined
        ? {}
        : { details: body.error.details }),
    },
  })
}

const buildPath = (
  path: string,
  query: Record<string, string | number | undefined>,
) => {
  const params = new URLSearchParams()
  for (const [k, v] of Object.entries(query))
    if (v !== undefined && v !== '') params.set(k, String(v))
  const qs = params.toString()
  return qs ? `${path}?${qs}` : path
}

async function send<T>(
  call: Call,
  path: string,
  init: RequestInit,
): Promise<T> {
  const { opts, doFetch, onError } = call
  let res: Response
  try {
    res = await doFetch(`${opts.baseUrl}${path}`, {
      ...init,
      headers: {
        ...init.headers,
        authorization: `Bearer ${opts.token}`,
      },
      signal: AbortSignal.timeout(15_000),
      ...(opts.socket ? { unix: opts.socket } : {}),
    } as RequestInit)
  } catch (err) {
    onError(err, `gateway ${path}`)
    throw new GraphQLError(
      'No se pudo hablar con el gateway. Revisá que esté arriba.',
      {
        extensions: { code: 'GATEWAY_UNAVAILABLE' },
      },
    )
  }
  const body = (await res.json().catch(() => null)) as (Reply & T) | null
  if (body?.ok === true) return body
  if (res.status === 401 || res.status === 404) {
    // 401: the admin token is wrong or revoked; 404: the gateway does not see us as loopback. Both are setup.
    onError(new Error(`HTTP ${res.status}`), `gateway ${path}`)
    if (!body?.error || res.status === 401) throw refused(res.status, body)
  }
  if (body?.error) throw refused(res.status, body)
  onError(new Error(`HTTP ${res.status}`), `gateway ${path}`)
  throw new GraphQLError(
    'El gateway respondió algo inesperado. El detalle quedó en el log.',
    {
      extensions: { code: 'GATEWAY_ERROR' },
    },
  )
}

export function createGatewayClient(opts: ClientOptions): GatewayClient {
  const doFetch = opts.fetch ?? fetch
  const onError =
    opts.onError ?? ((err, where) => console.error('[panel]', where, err))
  const call: Call = { opts, doFetch, onError }

  return {
    get(path, query = {}) {
      return send(call, buildPath(path, query), { method: 'GET' })
    },
    post(path, body) {
      return send(call, path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
    },
  }
}
