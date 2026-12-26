import { createQuickJsSandbox } from '@wefaber/codemode-sandbox-quickjs'
import { createCache } from './cache.ts'
import { loadConfig } from './config.ts'
import { createServer } from './server.ts'
import { createCloudflareSource } from './sources/cloudflare.ts'
import { createGscSource } from './sources/gsc.ts'
import { createProductSource } from './sources/product.ts'
import { createSeoSource } from './sources/seo.ts'
import { createStats } from './stats.ts'

const SOURCE_TIMEOUT_MS = 4_000

const config = loadConfig()
if (config.allowedTokens.size === 0)
  console.warn('stats: STATS_ALLOWED_TOKENS is empty, every call is refused')
if (!config.gscAccount)
  console.warn(
    'stats: no GSC_SERVICE_ACCOUNT_FILE, search sections read not_configured',
  )
if (!config.cloudflareToken)
  console.warn(
    'stats: no CLOUDFLARE_API_TOKEN, traffic sections read not_configured',
  )
for (const site of config.sites)
  if (site.product && !site.product.token)
    console.warn(`stats: ${site.id}: ${site.product.tokenEnv} is not set`)

const stats = createStats({
  sites: config.sites,
  cache: createCache(),
  sources: {
    search: config.gscAccount
      ? createGscSource({
          account: config.gscAccount,
          timeoutMs: SOURCE_TIMEOUT_MS,
        })
      : null,
    traffic: config.cloudflareToken
      ? createCloudflareSource({
          token: config.cloudflareToken,
          timeoutMs: SOURCE_TIMEOUT_MS,
        })
      : null,
    seo: createSeoSource({ timeoutMs: SOURCE_TIMEOUT_MS }),
    product: createProductSource({ timeoutMs: SOURCE_TIMEOUT_MS }),
  },
})

const fetch = createServer({
  stats,
  sandbox: createQuickJsSandbox(),
  gatewaySecret: config.gatewaySecret,
  allowedTokens: config.allowedTokens,
  // Log the error kind only: upstream messages can echo tokens or URLs.
  onError: (err, where) =>
    console.error(`stats: ${where}: ${(err as Error)?.name ?? 'Error'}`),
})

// Unix socket only in production: the gateway on the same host is the one caller (TCP only for local dev).
// reusePort:false stays explicit on unix too (Bun defaults SO_REUSEPORT); Bun's types only put reusePort on the TCP
// options, hence the directive.
const server =
  'unix' in config.listen
    ? // @ts-expect-error Bun types XOR reusePort out of the unix options; the runtime accepts it.
      Bun.serve({ unix: config.listen.unix, reusePort: false, fetch })
    : Bun.serve({
        hostname: config.listen.hostname,
        port: config.listen.port,
        fetch,
      })
console.log(
  'unix' in config.listen
    ? `stats listening on unix:${config.listen.unix}`
    : `stats listening on http://${config.listen.hostname}:${config.listen.port}`,
)

const shutdown = async () => {
  await server.stop()
  process.exit(0)
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
