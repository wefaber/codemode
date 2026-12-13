/** GraphQL over fetch. Errors keep the server's stable `extensions.code` so screens can react to it. */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message)
  }
}

type GqlResponse<T> = {
  data?: T
  errors?: {
    message: string
    extensions?: { code?: string; details?: Record<string, unknown> }
  }[]
  error?: { code: string; message: string }
}

export async function gql<T>(
  query: string,
  variables?: Record<string, unknown>,
): Promise<T> {
  let res: Response
  try {
    res = await fetch('/graphql', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query, variables }),
      credentials: 'same-origin',
    })
  } catch {
    throw new ApiError('No hay conexión con el panel', 'NETWORK')
  }
  if (res.status >= 500 && res.status !== 503)
    throw new ApiError(`El servidor respondió ${res.status}`, 'SERVER_ERROR')
  const body = (await res.json().catch(() => ({}))) as GqlResponse<T>
  if (res.status === 401)
    throw new ApiError(body.error?.message ?? 'Sin sesión', 'UNAUTHENTICATED')
  const first = body.errors?.[0]
  if (first)
    throw new ApiError(
      first.message,
      first.extensions?.code ?? 'ERROR',
      first.extensions?.details,
    )
  if (!body.data) throw new ApiError('Respuesta vacía del servidor', 'EMPTY')
  return body.data
}
