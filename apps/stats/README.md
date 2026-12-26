# stats

Site stats as a Code Mode product behind `mcp.wefaber.net`: Google Search Console, Cloudflare traffic, an on-page SEO check, and each product's own counts (accounts created, feedback received, releases). It also compares the days after two releases, so "what changed since 0.92.0" has an answer.

It is a separate service like every product: the gateway only routes to it over the unix socket `/run/wefaber/stats.sock`.

## Operations

All read-only, scope `stats:read`.

| Op                                                   | What it answers                                                                                                                       |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `stats.sites.list({})`                               | The configured sites and which sources each has set up.                                                                               |
| `stats.sites.get({ site, days?, sections? })`        | The last `days` (default 28) against the `days` before, per section: `search`, `traffic`, `seo`, `product`.                           |
| `stats.releases.list({ site, limit? })`              | Releases newest first, from the product source.                                                                                       |
| `stats.releases.compare({ site, from, to?, days? })` | Per-day averages in the `days` (default 14) after release `from` and after `to` (default the latest), with the change in each metric. |

Each section is `{ ok: true, ... }` or `{ ok: false, error }`, so a missing Cloudflare token doesn't hide the Search Console numbers. `error` is a kind (`not_configured`, `timeout`, `unauthorized`, `rate_limited`, `out_of_range`, `bad_response`, `upstream_error`, `not_requested`), never upstream text.

```js
const s = await codemode.stats.sites.get({ site: 'jobit', days: 7 })
const c = await codemode.stats.releases.compare({
  site: 'jobit',
  from: '0.92.0',
})
return { clicks: s.search.ok && s.search.metrics.clicks, since092: c.product }
```

## How the numbers are built

- **Search Console**: the range ends 3 days ago, because the last days are not final and read as a false drop. One `date` query covers both periods; top 10 queries and pages for the current one. CTR comes from the sums and position is impression-weighted, as Search Console's own totals.
- **Cloudflare**: up to yesterday. With `host` set, the adaptive dataset filtered to that host and to eyeball traffic (requests, visits); without it, the zone's daily rollups (requests, page views). Adaptive data is kept 31 days on every plan and one query spans 30 at most, so `days` is cut to 30 and there is no previous period past 15 days.
- **SEO**: the home page, `robots.txt` and the sitemap (same host only), checked for status, speed, title, description, canonical, `lang`, `h1`, `noindex`, Open Graph, JSON-LD, and a list of `issues`. Search position comes from the search section.
- **Product**: the product's own endpoint (contract below), up to yesterday, plus `today` so far.
- **Release windows**: from the release date to `days` later, cut the day before the next release and at yesterday. Different lengths are why every compare value is per day. Search windows stop 3 days back; traffic windows start no earlier than 31 days back, and `notes` says when that happened.

Dates are UTC days. Search Console uses Pacific time days, so a day can be a few hours off.

## Cost and limits

Everything is cached in memory: Search Console and SEO 6 hours, Cloudflare 1 hour, product sources 10 minutes. A cold `sites.get` makes at most 3 Search Console, 2 Cloudflare, 3 SEO and 1 product request; a warm one makes none. Cloudflare allows 300 GraphQL queries per 5 minutes and Search Console far more, so neither is close. Each upstream request has a 4 s timeout and the run 9 s (the gateway gives a product 10 s).

## Product source contract

A product that wants accounts, feedback and releases in its stats exposes one endpoint, protected by its own bearer token:

```
GET <url>?from=YYYY-MM-DD&to=YYYY-MM-DD
Authorization: Bearer <STATS_SOURCE_TOKEN_...>

{
  "version": "0.93.0",
  "releases": [{ "version": "0.93.0", "date": "2026-12-18", "title": "..." }],
  "daily": [{ "date": "2026-12-01", "accounts": 3, "feedback": 1 }],
  "feedback": { "open": 2, "total": 40 },
  "accounts": { "total": 120 }
}
```

Aggregates only, never people's data. `releases` are the public ones, any order. Fields outside this shape are dropped, not passed on.

## Configuration

`sites.json` (see [`sites.example.json`](./sites.example.json)) holds no secrets: ids, URLs, the Search Console property, the Cloudflare zone id and host, and the name of the env var with each product's token. The env is in [`.env.example`](./.env.example).

## Install on the VPS

1. **Search Console**: in Google Cloud, create a service account (no roles needed) and a JSON key. Save the key as `/home/hermes/deploy/stats/gsc-service-account.json` (`chmod 600`). In Search Console > Settings > Users and permissions, add the service account's email as a restricted user on each property.
2. **Cloudflare**: My Profile > API Tokens > Create token, custom, permission `Zone > Analytics > Read`, limited to the zones in `sites.json`. The zone id is on each zone's overview page.
3. **Env and sites**:
   ```sh
   mkdir -p ~/deploy/stats && cp /srv/codemode/current/apps/stats/sites.example.json ~/deploy/stats/sites.json
   cp /srv/codemode/current/apps/stats/.env.example ~/deploy/env/stats.env && chmod 600 ~/deploy/env/stats.env
   ```
   Fill both. `WCM_GATEWAY_SECRET` is the gateway's.
4. **Service**:
   ```sh
   sudo install -m 644 /srv/codemode/current/apps/stats/deploy/stats.service /etc/systemd/system/stats.service
   sudo systemctl daemon-reload && sudo systemctl enable --now stats
   curl -s --unix-socket /run/wefaber/stats.sock http://localhost/health
   ```
5. **Gateway**, from `apps/gateway`:
   ```sh
   bun src/cli.ts catalog publish ../stats/generated/spec.json --url http://unix:/run/wefaber/stats.sock
   bun src/cli.ts token create --label claude-stats --scopes stats:read --days 365
   read -rs T && printf %s "$T" | sha256sum | cut -d' ' -f1; unset T
   ```
   Put the hash in `STATS_ALLOWED_TOKENS` and `sudo systemctl restart stats`. For the Claude connector to see stats, the token it uses needs `stats:read` too (and its hash in the allowlist).

After a gateway deploy that changes `apps/stats`, run `sudo systemctl restart stats`.

## Develop

```sh
bun test apps/stats
bun run --cwd apps/stats gen        # after changing an op; CI checks it
```
