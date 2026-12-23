import { createAdminContext, type AdminDeps } from './adminContext.ts'
import { AdminError, fail, json, readBody } from './adminHttp.ts'
import {
  adminBudgets,
  adminHealth,
  adminRuns,
  listProducts,
  listTokens,
} from './adminReads.ts'
import {
  checkToken,
  createToken,
  publishProduct,
  revokeToken,
  setTokenLimits,
} from './adminTokens.ts'

export type { AdminDeps } from './adminContext.ts'
export { MAX_ADMIN_BODY } from './adminHttp.ts'

/** Marks a request that arrived on the admin unix socket (`WCM_ADMIN_SOCKET`): local by construction. */
export const UNIX_PEER = 'unix'
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1', UNIX_PEER])
/** Set by Nginx or Cloudflare: a request that carries any of them came from outside, even if the socket is loopback. */
const PROXIED = [
  'x-forwarded-for',
  'x-real-ip',
  'forwarded',
  'cf-connecting-ip',
]

/**
 * Only a process on this host, talking to the slot directly (loopback TCP or the admin unix socket), reaches
 * `/admin`. Anything else sees a plain 404.
 */
export const fromLoopback = (request: Request, peer: string | undefined) =>
  peer !== undefined &&
  LOOPBACK.has(peer) &&
  !PROXIED.some((h) => request.headers.has(h))

type Route = {
  method: 'GET' | 'POST'
  run: (request: Request, url: URL) => unknown
}

function createRoutes(
  ctx: ReturnType<typeof createAdminContext>,
): Record<string, Route> {
  return {
    '/admin/products': {
      method: 'GET',
      run: () => ({ products: listProducts(ctx) }),
    },
    '/admin/products/ops': {
      method: 'GET',
      run: (_, url) => {
        const entry = ctx.catalog.get(url.searchParams.get('product') ?? '')
        if (!entry)
          throw new AdminError(
            'NOT_FOUND',
            'Ese producto no está en el catálogo',
          )
        return {
          product: entry.product,
          version: entry.version,
          ops: entry.spec.ops.map((op) => ({
            id: op.id,
            scope: op.scope,
            summary: op.summary,
          })),
        }
      },
    },
    '/admin/products/publish': {
      method: 'POST',
      run: async (request) => publishProduct(ctx, await readBody(request)),
    },
    '/admin/tokens': {
      method: 'GET',
      run: () => ({ tokens: listTokens(ctx) }),
    },
    '/admin/tokens/create': {
      method: 'POST',
      run: async (request) => createToken(ctx, await readBody(request)),
    },
    '/admin/tokens/revoke': {
      method: 'POST',
      run: async (request) => revokeToken(ctx, await readBody(request)),
    },
    '/admin/tokens/limits': {
      method: 'POST',
      run: async (request) => setTokenLimits(ctx, await readBody(request)),
    },
    '/admin/tokens/check': {
      method: 'GET',
      run: (_, url) => checkToken(ctx, url.searchParams),
    },
    '/admin/runs': {
      method: 'GET',
      run: (_, url) => adminRuns(ctx, url.searchParams),
    },
    '/admin/budgets': { method: 'GET', run: () => adminBudgets(ctx) },
    '/admin/health': { method: 'GET', run: () => adminHealth(ctx) },
  }
}

/** `null` when the path is not under `/admin`; the gateway keeps routing it. */
async function handleAdmin(
  ctx: ReturnType<typeof createAdminContext>,
  routes: Record<string, Route>,
  request: Request,
  peer: string | undefined,
): Promise<Response | null> {
  const url = new URL(request.url)
  const { pathname } = url
  if (pathname !== '/admin' && !pathname.startsWith('/admin/')) return null
  if (!fromLoopback(request, peer)) return new Response(null, { status: 404 })
  try {
    const admin = ctx.tokens.authenticateAdmin(request)
    if (!admin)
      throw new AdminError(
        'UNAUTHENTICATED',
        'Hace falta un token admin válido',
      )
    if (pathname === '/admin/whoami')
      return json({ ok: true, label: admin.label })
    const route = routes[pathname]
    if (!route)
      throw new AdminError('NOT_FOUND', 'No existe esa ruta de administración')
    if (request.method !== route.method)
      return new Response(null, {
        status: 405,
        headers: { allow: route.method },
      })
    return json({
      ok: true,
      ...((await route.run(request, url)) as object),
    })
  } catch (err) {
    if (err instanceof AdminError) return fail(err)
    ctx.onError(err, `admin: ${pathname}`)
    return json(
      {
        ok: false,
        error: {
          code: 'HOST_ERROR',
          message:
            'Error interno del gateway; el detalle quedó en el log del servidor',
        },
      },
      500,
    )
  }
}

/**
 * Operator surface of the gateway (`/admin/*`, D6): plain JSON for the panel process, loopback only, behind a
 * `wcm_admin_…` token that agents can never use. Mutations go through the same catalog and token store as the CLI, so
 * the gateway stays the only writer of its database and there is one mutation path.
 */
export function createAdmin(deps: AdminDeps) {
  const ctx = createAdminContext(deps)
  const routes = createRoutes(ctx)
  return {
    handle: (request: Request, peer: string | undefined) =>
      handleAdmin(ctx, routes, request, peer),
  }
}
