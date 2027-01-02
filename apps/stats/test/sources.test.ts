import { describe, expect, test } from 'bun:test'
import { generateKeyPairSync } from 'node:crypto'
import { createCache } from '../src/cache.ts'
import { loadConfig, parseSites } from '../src/config.ts'
import { createCloudflareSource } from '../src/sources/cloudflare.ts'
import { createGscSource } from '../src/sources/gsc.ts'
import {
  createProductSource,
  parseProductStats,
} from '../src/sources/product.ts'
import { createSeoSource, parsePage, parseRobots } from '../src/sources/seo.ts'
import { SourceError } from '../src/sources/errors.ts'

type Seen = { url: string; init: RequestInit }
function fakeFetch(answer: (url: string, init: RequestInit) => Response) {
  const seen: Seen[] = []
  const f = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = input instanceof Request ? input.url : input.toString()
    seen.push({ url, init })
    const res = answer(url, init)
    Object.defineProperty(res, 'url', { value: url })
    return res
  }) as typeof fetch
  return { f, seen }
}

const RANGE = { from: '2026-12-01', to: '2026-12-07' }

describe('gsc', () => {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const account = {
    client_email: 'stats@example.iam.gserviceaccount.com',
    private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  }

  test('signs a read-only JWT once and queries by date', async () => {
    const { f, seen } = fakeFetch((url) =>
      url.includes('oauth2')
        ? Response.json({ access_token: 'tok', expires_in: 3600 })
        : Response.json({
            rows: [
              {
                keys: ['2026-12-02'],
                clicks: 2,
                impressions: 20,
                ctr: 0.1,
                position: 8,
              },
              {
                keys: ['2026-12-01'],
                clicks: 1,
                impressions: 10,
                ctr: 0.1,
                position: 9,
              },
            ],
          }),
    )
    const gsc = createGscSource({ account, fetch: f })
    const days = await gsc.daily('sc-domain:jobs.example.test', RANGE)
    await gsc.top('sc-domain:jobs.example.test', RANGE, 'query', 10)
    expect(days.map((d) => d.date)).toEqual(['2026-12-01', '2026-12-02'])
    expect(seen.filter((s) => s.url.includes('oauth2'))).toHaveLength(1)
    const assertion = new URLSearchParams(String(seen[0]!.init.body)).get(
      'assertion',
    )!
    const claims = JSON.parse(
      Buffer.from(assertion.split('.')[1]!, 'base64url').toString(),
    )
    expect(claims.scope).toBe(
      'https://www.googleapis.com/auth/webmasters.readonly',
    )
    expect(seen[1]!.url).toBe(
      'https://searchconsole.googleapis.com/webmasters/v3/sites/sc-domain%3Ajobs.example.test/searchAnalytics/query',
    )
    expect(JSON.parse(String(seen[1]!.init.body))).toMatchObject({
      dimensions: ['date'],
      startDate: '2026-12-01',
    })
    expect(
      (seen[1]!.init.headers as Record<string, string>).authorization,
    ).toBe('Bearer tok')
  })

  test('a 403 reads as unauthorized, an empty answer as no rows', async () => {
    const denied = createGscSource({
      account,
      fetch: fakeFetch((url) =>
        url.includes('oauth2')
          ? Response.json({ access_token: 't' })
          : new Response('no', { status: 403 }),
      ).f,
    })
    await expect(denied.daily('p', RANGE)).rejects.toMatchObject({
      kind: 'unauthorized',
    })
    const empty = createGscSource({
      account,
      fetch: fakeFetch((url) =>
        url.includes('oauth2')
          ? Response.json({ access_token: 't' })
          : Response.json({}),
      ).f,
    })
    expect(await empty.daily('p', RANGE)).toEqual([])
  })
})

describe('cloudflare', () => {
  test('per host: adaptive groups filtered to eyeball traffic', async () => {
    const { f, seen } = fakeFetch(() =>
      Response.json({
        data: {
          viewer: {
            zones: [
              {
                httpRequestsAdaptiveGroups: [
                  {
                    count: 50,
                    dimensions: { date: '2026-12-01' },
                    sum: { visits: 7, edgeResponseBytes: 1000 },
                  },
                ],
              },
            ],
          },
        },
      }),
    )
    const cf = createCloudflareSource({ token: 'cf', fetch: f })
    const days = await cf.daily('z'.repeat(32), 'jobs.example.test', RANGE)
    expect(days).toEqual([
      {
        date: '2026-12-01',
        requests: 50,
        visits: 7,
        pageViews: null,
        uniques: null,
        bytes: 1000,
      },
    ])
    const body = JSON.parse(String(seen[0]!.init.body))
    expect(body.query).toContain('httpRequestsAdaptiveGroups')
    expect(body.variables.filter).toEqual({
      date_geq: '2026-12-01',
      date_leq: '2026-12-07',
      clientRequestHTTPHost: 'jobs.example.test',
      requestSource: 'eyeball',
    })
  })

  test('whole zone: daily rollups with page views', async () => {
    const { f, seen } = fakeFetch(() =>
      Response.json({
        data: {
          viewer: {
            zones: [
              {
                httpRequests1dGroups: [
                  {
                    dimensions: { date: '2026-12-01' },
                    sum: { requests: 9, pageViews: 4, bytes: 3 },
                    uniq: { uniques: 2 },
                  },
                ],
              },
            ],
          },
        },
      }),
    )
    const days = await createCloudflareSource({ token: 'cf', fetch: f }).daily(
      'z',
      null,
      RANGE,
    )
    expect(days[0]).toEqual({
      date: '2026-12-01',
      requests: 9,
      visits: null,
      pageViews: 4,
      uniques: 2,
      bytes: 3,
    })
    expect(JSON.parse(String(seen[0]!.init.body)).query).toContain(
      'httpRequests1dGroups',
    )
  })

  test('GraphQL errors map to a kind, never to the upstream text', async () => {
    const cf = createCloudflareSource({
      token: 'cf',
      fetch: fakeFetch(() =>
        Response.json({
          data: null,
          errors: [{ message: 'cannot request data older than 31 days' }],
        }),
      ).f,
    })
    await expect(cf.daily('z', 'h', RANGE)).rejects.toMatchObject({
      kind: 'out_of_range',
    })
  })
})

describe('seo', () => {
  test('reads head tags', async () => {
    const page = await parsePage(
      `<html lang="es"><head><title> JobIt |  Trabajo </title><meta name="description" content="Ofertas"><link rel="canonical" href="https://x/"><meta property="og:title" content="x"><script type="application/ld+json">{}</script></head><body><h1>a</h1><h1>b</h1></body></html>`,
    )
    expect(page).toEqual({
      title: 'JobIt | Trabajo',
      description: 'Ofertas',
      canonical: 'https://x/',
      lang: 'es',
      h1Count: 2,
      noindex: false,
      openGraph: true,
      structuredData: true,
    })
  })

  test('robots: only the * group decides blocksAll', () => {
    expect(
      parseRobots(
        'User-agent: Bad\nDisallow: /\n\nUser-agent: *\nAllow: /\nSitemap: https://x/s.xml',
      ),
    ).toEqual({
      blocksAll: false,
      sitemaps: ['https://x/s.xml'],
    })
    expect(parseRobots('User-agent: *\nDisallow: /').blocksAll).toBe(true)
  })

  test('checks home, robots and a same-host sitemap only', async () => {
    const { f, seen } = fakeFetch((url) => {
      if (url.endsWith('/robots.txt'))
        return new Response(
          'User-agent: *\nAllow: /\nSitemap: https://evil.test/s.xml\nSitemap: https://site.test/s.xml',
        )
      if (url.endsWith('/s.xml'))
        return new Response(
          '<urlset><url><loc>a</loc></url><url><loc>b</loc></url></urlset>',
        )
      return new Response(
        '<html><head><title>Hi</title></head><body><h1>x</h1></body></html>',
      )
    })
    const r = await createSeoSource({ fetch: f }).check('https://site.test/')
    expect(seen.map((s) => s.url)).toEqual([
      'https://site.test/',
      'https://site.test/robots.txt',
      'https://site.test/s.xml',
    ])
    expect(r.sitemap).toEqual({
      url: 'https://site.test/s.xml',
      found: true,
      urls: 2,
    })
    expect(r.robots).toEqual({ found: true, blocksAll: false, sitemaps: 2 })
    expect(r.issues).toContain('no meta description')
    expect(r.issues).not.toContain('no sitemap found')
  })
})

describe('product', () => {
  test('keeps only the documented fields', () => {
    const s = parseProductStats({
      version: '0.93.0',
      releases: [
        { version: '0.92.0', date: '2026-12-10', title: 'x', secret: 1 },
        { version: '0.93.0', date: '2026-12-18' },
        { version: 'bad', date: 'yesterday' },
      ],
      daily: [
        { date: '2026-12-01', accounts: 3, feedback: -1, emails: ['a@b'] },
      ],
      feedback: { open: 2, total: 5 },
      accounts: { total: 10 },
      users: [{ email: 'a@b' }],
    })
    expect(s).toEqual({
      version: '0.93.0',
      releases: [
        { version: '0.93.0', date: '2026-12-18', title: null },
        { version: '0.92.0', date: '2026-12-10', title: 'x' },
      ],
      daily: [{ date: '2026-12-01', accounts: 3, feedback: 0 }],
      feedback: { open: 2, total: 5 },
      accounts: { total: 10 },
    })
  })

  test('sends the range and the bearer token, refuses redirects', async () => {
    const { f, seen } = fakeFetch(() => Response.json({ version: '1.0.0' }))
    await createProductSource({ fetch: f }).stats(
      'https://p.test/api/stats-source',
      'tok',
      RANGE,
    )
    expect(seen[0]!.url).toBe(
      'https://p.test/api/stats-source?from=2026-12-01&to=2026-12-07',
    )
    expect(
      (seen[0]!.init.headers as Record<string, string>).authorization,
    ).toBe('Bearer tok')
    expect(seen[0]!.init.redirect).toBe('error')
    const bad = createProductSource({
      fetch: fakeFetch(() => new Response('<html>')).f,
    })
    await expect(
      bad.stats('https://p.test/', 't', RANGE),
    ).rejects.toBeInstanceOf(SourceError)
  })
})

describe('config', () => {
  const sites = JSON.stringify({
    sites: [
      {
        id: 'jobit',
        url: 'https://jobs.wefaber.net',
        gsc: { property: 'sc-domain:jobs.wefaber.net' },
        cloudflare: { zoneTag: 'a'.repeat(32), host: 'jobs.wefaber.net' },
        product: {
          url: 'https://jobs.wefaber.net/api/stats-source',
          tokenEnv: 'STATS_SOURCE_TOKEN_JOBIT',
        },
      },
    ],
  })

  test('reads product tokens from the env var the sites file names', () => {
    const [s] = parseSites(sites, { STATS_SOURCE_TOKEN_JOBIT: ' t ' })
    expect(s!.product).toEqual({
      url: 'https://jobs.wefaber.net/api/stats-source',
      tokenEnv: 'STATS_SOURCE_TOKEN_JOBIT',
      token: 't',
    })
    expect(parseSites(sites, {})[0]!.product!.token).toBeNull()
  })

  test('refuses http urls, other env names and bad zone ids', () => {
    expect(() =>
      parseSites(JSON.stringify({ sites: [{ id: 'a', url: 'http://x' }] }), {}),
    ).toThrow('https')
    expect(() =>
      parseSites(
        JSON.stringify({
          sites: [
            {
              id: 'a',
              url: 'https://x',
              product: { url: 'https://x', tokenEnv: 'HOME' },
            },
          ],
        }),
        {},
      ),
    ).toThrow('tokenEnv')
    expect(() =>
      parseSites(
        JSON.stringify({
          sites: [{ id: 'a', url: 'https://x', cloudflare: { zoneTag: 'x' } }],
        }),
        {},
      ),
    ).toThrow('zoneTag')
  })

  test('fails closed and checks the secret', () => {
    const read = () => sites
    expect(() => loadConfig({ WCM_GATEWAY_SECRET: 'short' }, read)).toThrow(
      '32',
    )
    const c = loadConfig({ WCM_GATEWAY_SECRET: 's'.repeat(32) }, read)
    expect(c.allowedTokens.size).toBe(0)
    expect(c.listen).toEqual({ unix: '/run/wefaber/stats.sock' })
    expect(c.gscAccount).toBeNull()
    expect(() =>
      loadConfig(
        { WCM_GATEWAY_SECRET: 's'.repeat(32), STATS_ALLOWED_TOKENS: 'nothex' },
        read,
      ),
    ).toThrow('sha256')
  })
})

describe('cache', () => {
  test('dedupes in-flight loads and does not keep failures', async () => {
    let t = 0
    const cache = createCache({ now: () => t })
    let loads = 0
    const load = async () => ++loads
    await Promise.all([cache.get('k', 10, load), cache.get('k', 10, load)])
    expect(loads).toBe(1)
    t = 11
    await cache.get('k', 10, load)
    expect(loads).toBe(2)
    await cache
      .get('e', 10, () => Promise.reject(new Error('x')))
      .catch(() => {})
    expect(await cache.get('e', 10, async () => 'ok')).toBe('ok')
  })
})
