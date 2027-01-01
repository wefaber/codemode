import { SourceError, statusError } from './errors.ts'
import type { SeoReport, SeoSource } from './seo-types.ts'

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

type Tag = {
  getAttribute(name: string): string | null
  onEndTag?(callback: () => void): void
}

type PageState = { page: Page; title: string; inTitle: boolean }

function onHtmlTag(state: PageState, el: Tag) {
  state.page.lang = el.getAttribute('lang')
}

function onTitleTag(state: PageState, el: Tag) {
  if (state.page.title !== null || state.inTitle) return
  state.inTitle = true
  el.onEndTag?.(() => {
    state.page.title = state.title.trim().replace(/\s+/g, ' ')
    state.inTitle = false
  })
}

function onTitleText(state: PageState, text: string) {
  if (state.inTitle) state.title += text
}

function onMetaTag(state: PageState, el: Tag) {
  const name = (el.getAttribute('name') ?? '').toLowerCase()
  const prop = (el.getAttribute('property') ?? '').toLowerCase()
  const content = el.getAttribute('content')
  if (name === 'description' && state.page.description === null)
    state.page.description = content?.trim() ?? ''
  if (name === 'robots' && /noindex/i.test(content ?? ''))
    state.page.noindex = true
  if (prop.startsWith('og:')) state.page.openGraph = true
}

function onCanonicalTag(state: PageState, el: Tag) {
  state.page.canonical ??= el.getAttribute('href')
}

/** Reads the head tags with Bun's HTMLRewriter (a streaming parser, no DOM). */
export async function parsePage(html: string): Promise<Page> {
  const state: PageState = {
    page: {
      title: null,
      description: null,
      canonical: null,
      lang: null,
      h1Count: 0,
      noindex: false,
      openGraph: false,
      structuredData: false,
    },
    title: '',
    inTitle: false,
  }
  await new HTMLRewriter()
    .on('html', { element: (el) => onHtmlTag(state, el) })
    .on('title', {
      element: (el) => onTitleTag(state, el),
      text: (t) => onTitleText(state, t.text),
    })
    .on('meta', { element: (el) => onMetaTag(state, el) })
    .on('link[rel="canonical"]', {
      element: (el) => onCanonicalTag(state, el),
    })
    .on('h1', {
      element: () => {
        state.page.h1Count += 1
      },
    })
    .on('script[type="application/ld+json"]', {
      element: () => {
        state.page.structuredData = true
      },
    })
    .transform(new Response(html))
    .text()
  return state.page
}

type RobotsState = {
  sitemaps: string[]
  inStar: boolean
  groupHasRules: boolean
  blocksAll: boolean
}

function robotsLine(raw: string): [string, string] | null {
  const line = raw.replace(/#.*/, '').trim()
  const at = line.indexOf(':')
  if (at < 0) return null
  return [line.slice(0, at).trim().toLowerCase(), line.slice(at + 1).trim()]
}

function applySitemapLine(state: RobotsState, value: string) {
  if (value) state.sitemaps.push(value)
}

function applyUserAgentLine(state: RobotsState, value: string) {
  if (state.groupHasRules) {
    state.inStar = false
    state.groupHasRules = false
  }
  if (value === '*') state.inStar = true
}

function applyRuleLine(state: RobotsState, key: string, value: string) {
  state.groupHasRules = true
  if (state.inStar && key === 'disallow' && value === '/')
    state.blocksAll = true
}

function applyRobotsLine(state: RobotsState, raw: string) {
  const parsed = robotsLine(raw)
  if (!parsed) return
  const [key, value] = parsed
  if (key === 'sitemap') applySitemapLine(state, value)
  else if (key === 'user-agent') applyUserAgentLine(state, value)
  else if (key === 'disallow' || key === 'allow')
    applyRuleLine(state, key, value)
}

/** `blocksAll`: the `*` group disallows `/`. Only what a crawler without its own group would follow. */
export function parseRobots(text: string): {
  blocksAll: boolean
  sitemaps: string[]
} {
  const state: RobotsState = {
    sitemaps: [],
    inStar: false,
    groupHasRules: false,
    blocksAll: false,
  }
  for (const raw of text.split(/\r?\n/)) applyRobotsLine(state, raw)
  return { blocksAll: state.blocksAll, sitemaps: state.sitemaps }
}

type SeoBase = Omit<SeoReport, 'issues'>

function titleIssues(r: SeoBase, issues: string[]) {
  if (!r.title) issues.push('no <title>')
  else if (r.titleLength > 60)
    issues.push(`title is ${r.titleLength} chars (over 60)`)
}

function descriptionIssues(r: SeoBase, issues: string[]) {
  if (!r.description) issues.push('no meta description')
  else if (r.descriptionLength < 50 || r.descriptionLength > 160)
    issues.push(
      `meta description is ${r.descriptionLength} chars (50 to 160 reads best)`,
    )
}

function markupIssues(r: SeoBase, issues: string[]) {
  if (!r.canonical) issues.push('no canonical link')
  if (!r.lang) issues.push('no lang on <html>')
  if (r.h1Count !== 1) issues.push(`${r.h1Count} <h1> on the home (1 expected)`)
  if (r.noindex) issues.push('home has noindex')
  if (!r.openGraph) issues.push('no Open Graph tags')
  if (!r.structuredData) issues.push('no structured data (JSON-LD)')
}

function robotsIssues(r: SeoBase, issues: string[]) {
  if (!r.robots.found) issues.push('no robots.txt')
  if (r.robots.blocksAll) issues.push('robots.txt blocks every crawler')
  if (!r.sitemap.found) issues.push('no sitemap found')
}

function responseIssues(r: SeoBase, issues: string[]) {
  if (r.status !== 200) issues.push(`home answers HTTP ${r.status}`)
  if (!r.https) issues.push('home is not served over https')
  if (r.responseMs > 1_500) issues.push(`home took ${r.responseMs} ms`)
}

/** Builds the list of problems a person would fix first. Thresholds follow Google's own snippet guidance. */
export function seoIssues(r: Omit<SeoReport, 'issues'>): string[] {
  const issues: string[] = []
  responseIssues(r, issues)
  titleIssues(r, issues)
  descriptionIssues(r, issues)
  markupIssues(r, issues)
  robotsIssues(r, issues)
  return issues
}

type SeoState = {
  doFetch: typeof fetch
  timeoutMs: number
  now: () => number
}

const get = (state: SeoState, url: string) =>
  state.doFetch(url, {
    headers: {
      'user-agent': UA,
      accept: 'text/html,application/xml,text/plain',
    },
    redirect: 'follow',
    signal: AbortSignal.timeout(state.timeoutMs),
  })

type HomePage = {
  home: Response
  html: string
  page: Page
  finalUrl: URL
  responseMs: number
}

async function fetchHome(state: SeoState, url: string): Promise<HomePage> {
  const started = state.now()
  const home = await get(state, url)
  const responseMs = Math.max(0, state.now() - started)
  if (home.status >= 500) throw statusError(home.status)
  const html = await readCapped(home)
  const page = await parsePage(html)
  return { home, html, page, finalUrl: new URL(home.url || url), responseMs }
}

function sameHostSitemap(sitemaps: string[], host: string): string | null {
  const found = sitemaps.find((s) => {
    try {
      return new URL(s).host === host
    } catch {
      return false
    }
  })
  return found ?? null
}

type RobotsResult = {
  robots: { found: boolean; blocksAll: boolean; sitemaps: number }
  sitemapUrl: string
}

async function fetchRobots(
  state: SeoState,
  origin: string,
  host: string,
): Promise<RobotsResult> {
  const fallback = `${origin}/sitemap.xml`
  const robotsRes = await get(state, `${origin}/robots.txt`).catch(() => null)
  if (!robotsRes?.ok)
    return {
      robots: { found: false, blocksAll: false, sitemaps: 0 },
      sitemapUrl: fallback,
    }
  const parsed = parseRobots(await readCapped(robotsRes))
  return {
    robots: {
      found: true,
      blocksAll: parsed.blocksAll,
      sitemaps: parsed.sitemaps.length,
    },
    sitemapUrl: sameHostSitemap(parsed.sitemaps, host) ?? fallback,
  }
}

type SitemapResult = SeoReport['sitemap']

async function fetchSitemap(
  state: SeoState,
  sitemapUrl: string,
): Promise<SitemapResult> {
  try {
    const res = await get(state, sitemapUrl)
    if (!res.ok) return { url: sitemapUrl, found: false, urls: null }
    const xml = await readCapped(res)
    return {
      url: sitemapUrl,
      found: /<(urlset|sitemapindex)[\s>]/.test(xml),
      urls: (xml.match(/<loc>/g) ?? []).length,
    }
  } catch {
    // A sitemap that times out reads as not found.
    return { url: sitemapUrl, found: false, urls: null }
  }
}

function buildReport(
  state: SeoState,
  homePage: HomePage,
  robots: RobotsResult['robots'],
  sitemap: SitemapResult,
): SeoReport {
  const { home, page, finalUrl, responseMs } = homePage
  const base: SeoBase = {
    checkedAt: new Date(state.now()).toISOString(),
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
  if (!homePage.html && home.ok) throw new SourceError('bad_response')
  return { ...base, issues: seoIssues(base) }
}

async function checkSite(state: SeoState, url: string): Promise<SeoReport> {
  const homePage = await fetchHome(state, url)
  const { robots, sitemapUrl } = await fetchRobots(
    state,
    homePage.finalUrl.origin,
    homePage.finalUrl.host,
  )
  const sitemap = await fetchSitemap(state, sitemapUrl)
  return buildReport(state, homePage, robots, sitemap)
}

/**
 * On-page technical check of a configured site: the home page, robots.txt and the sitemap. Three requests at most, all
 * on the site's own host (a sitemap on another host is ignored), bodies capped at 2 MB.
 */
export function createSeoSource(
  opts: { fetch?: typeof fetch; timeoutMs?: number; now?: () => number } = {},
): SeoSource {
  const state: SeoState = {
    doFetch: opts.fetch ?? fetch,
    timeoutMs: opts.timeoutMs ?? 6_000,
    now: opts.now ?? Date.now,
  }
  return {
    check: (url) => checkSite(state, url),
  }
}
