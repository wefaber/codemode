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

export function createGatewayClient(opts: {
  /** Ends in `/admin`. */
  baseUrl: string
  /** Unix socket of the gateway's admin listener; `null` for a loopback TCP address. */
  socket: string | null
  token: string
  fetch?: typeof fetch
  onError?: (err: unknown, where: string) => void
}): GatewayClient {
  const doFetch = opts.fetch ?? fetch
  const onError =
    opts.onError ?? ((err, where) => console.error('[panel]', where, err))

  async function send<T>(path: string, init: RequestInit): Promise<T> {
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
      if (!body?.error || res.status === 401)
        throw new GraphQLError(
          'El gateway no acepta al panel (token admin o acceso por loopback). El detalle quedó en el log.',
          { extensions: { code: 'GATEWAY_REFUSED' } },
        )
    }
    if (body?.error)
      throw new GraphQLError(body.error.message, {
        extensions: {
          code: body.error.code,
          ...(body.error.details === undefined
            ? {}
            : { details: body.error.details }),
        },
      })
    onError(new Error(`HTTP ${res.status}`), `gateway ${path}`)
    throw new GraphQLError(
      'El gateway respondió algo inesperado. El detalle quedó en el log.',
      {
        extensions: { code: 'GATEWAY_ERROR' },
      },
    )
  }

  return {
    get(path, query = {}) {
      const params = new URLSearchParams()
      for (const [k, v] of Object.entries(query))
        if (v !== undefined && v !== '') params.set(k, String(v))
      const qs = params.toString()
      return send(qs ? `${path}?${qs}` : path, { method: 'GET' })
    },
    post(path, body) {
      return send(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
    },
  }
}
