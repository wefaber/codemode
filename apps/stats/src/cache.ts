/**
 * In-memory TTL cache with in-flight dedupe: two runs asking the same thing at once share one upstream call. Failures
 * are not cached, so a timeout is retried on the next run. Bounded, oldest entry out first.
 */
export type Cache = {
  get<T>(key: string, ttlMs: number, load: () => Promise<T>): Promise<T>
  clear(): void
}

export function createCache(
  opts: { maxEntries?: number; now?: () => number } = {},
): Cache {
  const max = opts.maxEntries ?? 500
  const now = opts.now ?? Date.now
  const done = new Map<string, { at: number; ttl: number; value: unknown }>()
  const pending = new Map<string, Promise<unknown>>()
  return {
    async get<T>(key: string, ttlMs: number, load: () => Promise<T>) {
      const hit = done.get(key)
      if (hit && now() - hit.at < hit.ttl) return hit.value as T
      if (hit) done.delete(key)
      const inflight = pending.get(key)
      if (inflight) return inflight as Promise<T>
      const p = load()
        .then((value) => {
          done.set(key, { at: now(), ttl: ttlMs, value })
          while (done.size > max) done.delete(done.keys().next().value!)
          return value
        })
        .finally(() => pending.delete(key))
      pending.set(key, p)
      return p
    },
    clear() {
      done.clear()
      pending.clear()
    },
  }
}
