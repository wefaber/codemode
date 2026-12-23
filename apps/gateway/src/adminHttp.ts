import type { WcmErrorCode } from '@wefaber/codemode'

export const MAX_ADMIN_BODY = 1024 * 1024

const STATUS: Partial<Record<WcmErrorCode, number>> = {
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  VALIDATION: 400,
  NOT_FOUND: 404,
  SPEC_MISMATCH: 409,
  LIMIT_REACHED: 413,
  RATE_LIMITED: 429,
}

export class AdminError extends Error {
  constructor(
    readonly code: WcmErrorCode,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message)
  }
}

const SECURITY_HEADERS = {
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
}

export const json = (
  body: unknown,
  status = 200,
  headers?: Record<string, string>,
) =>
  Response.json(body, { status, headers: { ...SECURITY_HEADERS, ...headers } })

export const fail = (err: AdminError) =>
  json(
    {
      ok: false,
      error: {
        code: err.code,
        message: err.message,
        ...(err.details ? { details: err.details } : {}),
      },
    },
    STATUS[err.code] ?? 500,
  )

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

export async function readBody(
  request: Request,
): Promise<Record<string, unknown>> {
  const text = await request.text()
  if (new TextEncoder().encode(text).byteLength > MAX_ADMIN_BODY)
    throw new AdminError('LIMIT_REACHED', 'El cuerpo no puede pasar de 1 MB')
  let body: unknown
  try {
    body = JSON.parse(text)
  } catch {
    throw new AdminError('VALIDATION', 'El cuerpo no es JSON válido')
  }
  if (!isObject(body))
    throw new AdminError('VALIDATION', 'El cuerpo tiene que ser un objeto')
  return body
}
