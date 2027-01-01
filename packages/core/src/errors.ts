import { WCM_ERROR_CODES, type WcmErrorCode } from './constants.ts'
import type { SandboxErrorCode } from './sandbox.ts'

/**
 * Domain error an operation throws (SPEC R12): the sandbox and the transports carry the code, never the stack.
 * Any error with a string `code` crosses the host boundary the same way, so a product's own error class works too.
 */
export class OpError extends Error {
  readonly code: WcmErrorCode
  constructor(code: WcmErrorCode, message: string) {
    super(message)
    this.name = 'OpError'
    this.code = code
  }
}

/** The string `code` of an error, if it has one. */
export function codeOf(err: unknown): string | undefined {
  const code = (err as { code?: unknown } | null)?.code
  return typeof code === 'string' ? code : undefined
}

const KNOWN_CODES = new Set<string>(WCM_ERROR_CODES)

/**
 * The code a failed host call carries into the sandbox: a listed one as is, any other string code as a generic
 * `HOST_ERROR`, and no code at all when the error carries none.
 */
export function hostCode(err: unknown): SandboxErrorCode | undefined {
  const code = codeOf(err)
  if (code === undefined) return undefined
  return KNOWN_CODES.has(code) ? (code as SandboxErrorCode) : 'HOST_ERROR'
}
