import { Elysia } from 'elysia'
import { createYoga } from 'graphql-yoga'
import { existsSync } from 'node:fs'
import { join, normalize, sep } from 'node:path'
import type { Person } from './access.ts'
import type { GatewayClient } from './gateway.ts'
import { limitsPlugin } from './limits.ts'
import { schema, type Ctx } from './schema.ts'

export type AppDeps = {
  gateway: GatewayClient
  /** Cloudflare Access (or the development stand-in): who is asking, or `null`. */
  identify: (request: Request) => Promise<Person | null>
  version: string
  production: boolean
  distDir?: string
}

const SECURITY = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
}

const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ')

const json = (body: unknown, status = 200) =>
  Response.json(body, {
    status,
    headers: { ...SECURITY, 'cache-control': 'no-store' },
  })

const failure = (status: number, code: string, message: string) =>
  json({ ok: false, error: { code, message } }, status)

/**
 * HTTP shell of the panel: `/health`, `/ready`, `/graphql` behind Cloudflare Access and, when built, the SPA with
 * hashed assets cached for a year. The admin token never leaves this process.
 */
export function createApp(deps: AppDeps) {
  const distDir = deps.distDir ?? join(import.meta.dir, '..', 'dist')
  const yoga = createYoga<{ ctx: Ctx }>({
    schema,
    graphqlEndpoint: '/graphql',
    graphiql: !deps.production,
    landingPage: false,
    maskedErrors: true,
    logging: 'warn',
    plugins: [limitsPlugin()],
    context: ({ ctx }) => ctx,
  })

  const app = new Elysia()
    .get('/health', () => json({ ok: true, version: deps.version }))
    .get('/ready', async () => {
      try {
        await deps.gateway.get('/whoami')
        return json({ ok: true, gateway: true })
      } catch {
        return json({ ok: false, gateway: false }, 503)
      }
    })
    .all('/graphql', async ({ request }) => {
      const person = await deps.identify(request)
      if (!person)
        return failure(
          401,
          'UNAUTHENTICATED',
          'Entrá por codemode.wefaber.net con tu cuenta de Cloudflare Access',
        )
      // JSON only: a cross-site form cannot send it without a preflight, which this origin never answers.
      if (
        request.method !== 'POST' ||
        !(request.headers.get('content-type') ?? '').startsWith(
          'application/json',
        )
      )
        return failure(
          415,
          'VALIDATION',
          'El panel sólo acepta POST con JSON en /graphql',
        )
      return yoga.fetch(request, { ctx: { person, gateway: deps.gateway } })
    })

  if (existsSync(distDir)) {
    const index = join(distDir, 'index.html')
    app.get('/*', ({ request }) => {
      const path = normalize(
        decodeURIComponent(new URL(request.url).pathname),
      ).replace(/^[/\\]+/, '')
      const file = join(distDir, path)
      const inside = file.startsWith(distDir + sep)
      if (path && inside && existsSync(file) && Bun.file(file).size > 0) {
        const immutable = path.startsWith('assets')
        return new Response(Bun.file(file), {
          headers: {
            ...SECURITY,
            'cache-control': immutable
              ? 'public, max-age=31536000, immutable'
              : 'no-cache',
          },
        })
      }
      return new Response(Bun.file(index), {
        headers: {
          ...SECURITY,
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'no-cache',
          'content-security-policy': CSP,
        },
      })
    })
  }
  return app
}
