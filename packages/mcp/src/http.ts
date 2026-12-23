import type { WcmErrorCode } from '@wefaber/codemode'
import type { CodeOutcome } from './run.ts'

const STATUS: Partial<Record<WcmErrorCode, number>> = {
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  VALIDATION: 400,
  LIMIT_REACHED: 413,
  RATE_LIMITED: 429,
}

export const errorResponse = (
  code: WcmErrorCode,
  message: string,
  headers?: Record<string, string>,
) =>
  Response.json(
    { ok: false, error: { code, message } },
    { status: STATUS[code] ?? 500, headers },
  )

export const outcomeStatus = (outcome: CodeOutcome): number => {
  if (outcome.ok) return 200
  if (outcome.error.code === 'RATE_LIMITED') return 429
  if (outcome.error.code === 'VALIDATION') return 400
  return 200
}
