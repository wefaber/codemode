// Bun's fetch `unix` option addresses a socket directly, so a product published as
// `http://unix:/run/wefaber/<app>.sock<route>` is called on localhost over that socket.
// URL objects drop the empty-port colon (`http://unix/run/...`), hence the optional `:`.
const UNIX_URL = /^http:\/\/unix:?(\/[\s\S]+?\.sock)([\s\S]*)$/

export function createProductFetch(
  baseFetch: typeof fetch = fetch,
): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    if (typeof input === 'string' || input instanceof URL) {
      const raw = typeof input === 'string' ? input : input.toString()
      const match = UNIX_URL.exec(raw)
      if (match) {
        const socketPath = match[1]!
        const route = match[2] || '/'
        return baseFetch(`http://localhost${route}`, {
          ...init,
          unix: socketPath,
        } as RequestInit)
      }
    }
    // Request objects and non-unix URLs pass through unchanged.
    return baseFetch(input, init)
  }) as typeof fetch
}
