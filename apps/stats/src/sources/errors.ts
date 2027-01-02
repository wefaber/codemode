/** The kinds a source failure can report without leaking upstream text. */
export type SourceErrorKind =
  | 'not_configured'
  | 'timeout'
  | 'unauthorized'
  | 'rate_limited'
  | 'upstream_error'
  | 'bad_response'
  | 'out_of_range'
  | 'not_requested'

/** A failure a section can report without leaking upstream text. */
export class SourceError extends Error {
  constructor(
    readonly kind: SourceErrorKind,
    message?: string,
  ) {
    super(message ?? kind)
    this.name = 'SourceError'
  }
}

/** Maps a thrown value to the kind the section reports. Anything unknown is `upstream_error`. */
export function errorKind(err: unknown): SourceErrorKind {
  if (err instanceof SourceError) return err.kind
  const name = (err as Error)?.name
  if (name === 'TimeoutError' || name === 'AbortError') return 'timeout'
  return 'upstream_error'
}

/** Status code to kind, for fetch-based sources. */
export function statusError(status: number): SourceError {
  if (status === 401 || status === 403) return new SourceError('unauthorized')
  if (status === 429) return new SourceError('rate_limited')
  return new SourceError('upstream_error', `HTTP ${status}`)
}
