import type { Site } from '../src/config.ts'
import { addDays, spanDays } from '../src/day.ts'
import type { Range } from '../src/range.ts'
import { createCache } from '../src/cache.ts'
import { SourceError } from '../src/sources/errors.ts'
import type { ProductSource } from '../src/sources/product-types.ts'
import type { SearchSource } from '../src/sources/search-types.ts'
import type { SeoSource } from '../src/sources/seo-types.ts'
import type { TrafficSource } from '../src/sources/traffic-types.ts'
import { createStats } from '../src/stats.ts'

export const TOKEN = 'a'.repeat(64)
export const NOW = Date.parse('2026-12-26T12:00:00Z')
export const RELEASES = [
  { version: '0.93.0', date: '2026-12-18', title: 'Mapa de ofertas' },
  { version: '0.92.0', date: '2026-12-10', title: 'Feedback' },
  { version: '0.90.0', date: '2026-11-01', title: null },
]
const NEW = '2026-12-18'

export const SITES: Site[] = [
  {
    id: 'jobit',
    name: 'JobIt',
    url: 'https://jobs.example.test/',
    gsc: { property: 'sc-domain:jobs.example.test' },
    cloudflare: { zoneTag: 'f'.repeat(32), host: 'jobs.example.test' },
    product: {
      url: 'https://jobs.example.test/api/stats-source',
      tokenEnv: 'STATS_SOURCE_TOKEN_JOBIT',
      token: 'source-token',
    },
  },
  {
    id: 'site',
    name: 'Site',
    url: 'https://site.example.test/',
    gsc: null,
    cloudflare: null,
    product: null,
  },
]

const days = (r: Range) =>
  Array.from({ length: spanDays(r.from, r.to) }, (_, i) => addDays(r.from, i))

export function fakeSources() {
  const calls: string[] = []
  const search: SearchSource = {
    async daily(_property, range) {
      calls.push(`gsc:daily:${range.from}:${range.to}`)
      return days(range).map((date) =>
        date >= NEW
          ? { date, clicks: 20, impressions: 150, ctr: 20 / 150, position: 10 }
          : { date, clicks: 10, impressions: 100, ctr: 0.1, position: 12 },
      )
    },
    async top(_property, _range, dimension) {
      calls.push(`gsc:${dimension}`)
      return [
        {
          key:
            dimension === 'query'
              ? 'trabajo montevideo'
              : 'https://jobs.example.test/',
          clicks: 5,
          impressions: 50,
          ctr: 0.1,
          position: 4,
        },
      ]
    },
  }
  const traffic: TrafficSource = {
    async daily(_zoneTag, _host, range) {
      calls.push(`cf:${range.from}:${range.to}`)
      return days(range).map((date) => ({
        date,
        requests: date >= NEW ? 2000 : 1000,
        visits: 100,
        pageViews: null,
        uniques: null,
        bytes: 1,
      }))
    },
  }
  const seo: SeoSource = {
    async check() {
      calls.push('seo')
      throw new SourceError('timeout')
    },
  }
  const product: ProductSource = {
    async stats(_url, token, range) {
      calls.push(`product:${range.from}:${range.to}`)
      if (token !== 'source-token') throw new SourceError('unauthorized')
      return {
        version: '0.93.0',
        releases: RELEASES,
        daily: days(range).map((date) => ({
          date,
          accounts: date >= NEW ? 4 : 2,
          feedback: date >= NEW ? 1 : 0,
        })),
        feedback: { open: 3, total: 9 },
        accounts: { total: 120 },
      }
    },
  }
  const stats = createStats({
    sites: SITES,
    sources: { search, traffic, seo, product },
    cache: createCache({ now: () => NOW }),
    now: () => NOW,
  })
  return { stats, calls }
}
