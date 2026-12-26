import {
  SourceError,
  statusError,
  type SeoReport,
  type SeoSource,
} from './types.ts'

const MAX_BYTES = 2 * 1024 * 1024
const UA = 'WeFaberStats/0.1 (+https://wefaber.net)'

async function readCapped(res: Response): Promise<string> {
  if (!res.body) return ''
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  while (size < MAX_BYTES) {
    const { done, value } = await reader.read()
    if (done) break
    chunks.push(value)
    size += value.byteLength
  }
  await reader.cancel().catch(() => {})
  return new TextDecoder().decode(Buffer.concat(chunks).subarray(0, MAX_BYTES))
}

type Page = {
  title: string | null
  description: string | null
  canonical: string | null
  lang: string | null
  h1Count: number
  noindex: boolean
  openGraph: boolean
  structuredData: boolean
}

/** Reads the head tags with Bun's HTMLRewriter (a streaming parser, no DOM). */
export async function parsePage(html: string): Promise<Page> {
  const page: Page = {
    title: null,
    description: null,
    canonical: null,
    lang: null,
    h1Count: 0,
    noindex: false,
    openGraph: false,
    structuredData: false,
  }
  let title = ''
  let inTitle = false
  await new HTMLRewriter()
    .on('html', {
      element(el) {
        page.lang = el.getAttribute('lang')
      },
    })
    .on('title', {
      element(el) {
        if (page.title !== null || inTitle) return
        inTitle = true
        el.onEndTag(() => {
          page.title = title.trim().replace(/\s+/g, ' ')
          inTitle = false
        })
      },
      text(t) {
        if (inTitle) title += t.text
      },
    })
    .on('meta', {
      element(el) {
        const name = (el.getAttribute('name') ?? '').toLowerCase()
        const prop = (el.getAttribute('property') ?? '').toLowerCase()
        const content = el.getAttribute('content')
        if (name === 'description' && page.description === null)
          page.description = content?.trim() ?? ''
        if (name === 'robots' && /noindex/i.test(content ?? ''))
          page.noindex = true
        if (prop.startsWith('og:')) page.openGraph = true
      },
    })
    .on('link[rel="canonical"]', {
      element(el) {
        page.canonical ??= el.getAttribute('href')
      },
    })
    .on('h1', {
      element() {
        page.h1Count += 1
      },
    })
    .on('script[type="application/ld+json"]', {
      element() {
        page.structuredData = true
      },
    })
    .transform(new Response(html))
    .text()
  return page
}

/** `blocksAll`: the `*` group disallows `/`. Only what a crawler without its own group would follow. */
export function parseRobots(text: string): {
  blocksAll: boolean
  sitemaps: string[]
} {
  const sitemaps: string[] = []
  let inStar = false
  let groupHasRules = false
  let blocksAll = false
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, '').trim()
    const at = line.indexOf(':')
    if (at < 0) continue
    const key = line.slice(0, at).trim().toLowerCase()
    const value = line.slice(at + 1).trim()
    if (key === 'sitemap') {
      if (value) sitemaps.push(value)
    } else if (key === 'user-agent') {
      if (groupHasRules) {
        inStar = false
        groupHasRules = false
      }
      if (value === '*') inStar = true
    } else if (key === 'disallow' || key === 'allow') {
      groupHasRules = true
      if (inStar && key === 'disallow' && value === '/') blocksAll = true
    }
  }
  return { blocksAll, sitemaps }
}

/** Builds the list of problems a person would fix first. Thresholds follow Google's own snippet guidance. */
export function seoIssues(r: Omit<SeoReport, 'issues'>): string[] {
  const issues: string[] = []
  if (r.status !== 200) issues.push(`home answers HTTP ${r.status}`)
  if (!r.https) issues.push('home is not served over https')
  if (r.responseMs > 1_500) issues.push(`home took ${r.responseMs} ms`)
  if (!r.title) issues.push('no <title>')
  else if (r.titleLength > 60)
    issues.push(`title is ${r.titleLength} chars (over 60)`)
  if (!r.description) issues.push('no meta description')
  else if (r.descriptionLength < 50 || r.descriptionLength > 160)
    issues.push(
      `meta description is ${r.descriptionLength} chars (50 to 160 reads best)`,
    )
  if (!r.canonical) issues.push('no canonical link')
  if (!r.lang) issues.push('no lang on <html>')
  if (r.h1Count !== 1) issues.push(`${r.h1Count} <h1> on the home (1 expected)`)
  if (r.noindex) issues.push('home has noindex')
  if (!r.openGraph) issues.push('no Open Graph tags')
  if (!r.structuredData) issues.push('no structured data (JSON-LD)')
  if (!r.robots.found) issues.push('no robots.txt')
  if (r.robots.blocksAll) issues.push('robots.txt blocks every crawler')
  if (!r.sitemap.found) issues.push('no sitemap found')
  return issues
}

/**
 * On-page technical check of a configured site: the home page, robots.txt and the sitemap. Three requests at most, all
 * on the site's own host (a sitemap on another host is ignored), bodies capped at 2 MB.
 */
export function createSeoSource(
  opts: { fetch?: typeof fetch; timeoutMs?: number; now?: () => number } = {},
): SeoSource {
  const doFetch = opts.fetch ?? fetch
  const timeoutMs = opts.timeoutMs ?? 6_000
  const now = opts.now ?? Date.now
  const get = (url: string) =>
    doFetch(url, {
      headers: {
        'user-agent': UA,
        accept: 'text/html,application/xml,text/plain',
      },
      redirect: 'follow',
      signal: AbortSignal.timeout(timeoutMs),
    })

  return {
    async check(url) {
      const started = now()
      const home = await get(url)
      const responseMs = Math.max(0, now() - started)
      if (home.status >= 500) throw statusError(home.status)
      const html = await readCapped(home)
      const page = await parsePage(html)
      const finalUrl = new URL(home.url || url)
      const origin = finalUrl.origin

      let robots = { found: false, blocksAll: false, sitemaps: 0 }
      let sitemapUrl = `${origin}/sitemap.xml`
      const robotsRes = await get(`${origin}/robots.txt`).catch(() => null)
      if (robotsRes?.ok) {
        const parsed = parseRobots(await readCapped(robotsRes))
        robots = {
          found: true,
          blocksAll: parsed.blocksAll,
          sitemaps: parsed.sitemaps.length,
        }
        const sameHost = parsed.sitemaps.find((s) => {
          try {
            return new URL(s).host === finalUrl.host
          } catch {
            return false
          }
        })
        if (sameHost) sitemapUrl = sameHost
      }
      let sitemap = {
        url: sitemapUrl as string | null,
        found: false,
        urls: null as number | null,
      }
      try {
        const res = await get(sitemapUrl)
        if (res.ok) {
          const xml = await readCapped(res)
          sitemap = {
            url: sitemapUrl,
            found: /<(urlset|sitemapindex)[\s>]/.test(xml),
            urls: (xml.match(/<loc>/g) ?? []).length,
          }
        }
      } catch {
        // A sitemap that times out reads as not found.
      }

      const base = {
        checkedAt: new Date(now()).toISOString(),
        url: finalUrl.toString(),
        status: home.status,
        responseMs,
        https: finalUrl.protocol === 'https:',
        title: page.title,
        titleLength: page.title?.length ?? 0,
        description: page.description,
        descriptionLength: page.description?.length ?? 0,
        canonical: page.canonical,
        lang: page.lang,
        h1Count: page.h1Count,
        noindex: page.noindex,
        openGraph: page.openGraph,
        structuredData: page.structuredData,
        robots,
        sitemap,
      }
      if (!html && home.ok) throw new SourceError('bad_response')
      return { ...base, issues: seoIssues(base) }
    },
  }
}
