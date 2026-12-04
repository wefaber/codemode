# Panel del gateway

`apps/panel`: la consola de operador del gateway de Code Mode, en `codemode.wefaber.net` (configurable con
`PANEL_PUBLIC_URL`). Decisión y razones: [D6](DECISIONS.md#d6--panel-del-gateway-app-aparte-detrás-de-access-admin-sólo-local).

## Qué gestiona

| Sección | Qué muestra y qué hace |
| --- | --- |
| Salud | Gateway (versión, uptime, base) y `/health` + `/ready` de cada producto, con latencia, en vivo |
| Productos | Catálogo con versión, major, URL, cantidad de ops y salud; spec por producto (id, scope, resumen); publicar un `spec.json` con las validaciones de `catalog publish`, incluida la confirmación explícita de una major nueva |
| Tokens | Tokens de agentes con nombre, scopes, vencimiento, último uso y revocados; crear (el token se muestra una vez, con copiar), revocar por prefijo |
| Runs | Últimos runs con producto, token (nombre + hash corto), operación, duración, bytes, truncado y código de error; filtros por producto, token, error y ventana; p50, p95 y tasa de error, total y por producto |
| Presupuestos | Por token: llamadas de este minuto y bytes de hoy contra los límites, lo que queda y cuándo se reinicia |

Estados de carga, vacío y error en cada sección. Tema `forest` de `@wefaber/tokens` (oscuro por defecto, claro desde el
header): es una herramienta de operador como WePanel y tabula, y forest es el tema de las herramientas de la casa.
Primitivas de `@wefaber/ui` (`Tile`, `Button`, `Chip`, `Field`, `Dialog`, `Dock`, `SectionTransition`, `BackToTop`,
`EmptyState`), íconos de `lucide-react`, sin colores sueltos.

## Cómo está armado

```
apps/panel
├── server/   index.ts (boot) · app.ts (Elysia: /health, /ready, /graphql, estáticos) · schema.ts (Pothos)
│             access.ts (JWT de Cloudflare Access) · gateway.ts (cliente de /admin) · config.ts · limits.ts
├── src/      React 19 + Vite + Tailwind v4: app/App.tsx, features/<sección>, components/ui.tsx, lib/
└── deploy/   unit, vhost, tmpfiles, deploy-panel.sh y README (propuestos, no aplicados)
```

El navegador sólo habla con `/graphql` del panel. El panel sólo habla con `/admin/*` del gateway, con el token admin
que lee de su env. El gateway es el único que escribe su SQLite.

### API admin del gateway (`apps/gateway/src/admin.ts`)

Sólo local (loopback sin headers de proxy, o el socket `WCM_ADMIN_SOCKET`) y con `Authorization: Bearer wcm_admin_…`.
Desde afuera: `404`.

| Ruta | |
| --- | --- |
| `GET /admin/whoami` | etiqueta del token admin (lo usa `/ready` del panel) |
| `GET /admin/health` | gateway + `/health` y `/ready` de cada producto (5 s de límite) |
| `GET /admin/products`, `GET /admin/products/ops?product=` | catálogo y ops de un producto |
| `POST /admin/products/publish` `{spec, url, acceptMajor?}` | `409 SPEC_MISMATCH` si cambia la major sin `acceptMajor` |
| `GET /admin/tokens` | tokens de agentes, hash de 12 caracteres |
| `POST /admin/tokens/create` `{label, scopes, days?}` | devuelve el token una vez |
| `POST /admin/tokens/revoke` `{prefix}` | sólo tokens de agentes |
| `GET /admin/runs?product=&token=&error=any\|none\|CODE&hours=&limit=` | runs + p50/p95 + por producto |
| `GET /admin/budgets` | límites y consumo por token |

## Token admin

En el host que tiene la base (nunca en el repo, nunca en el chat):

```bash
WCM_GATEWAY_DB=/srv/codemode/data/gateway.sqlite /opt/bun/bun apps/gateway/src/cli.ts token admin-create --label "panel" --days 365
```

Va a `~/deploy/env/codemode-panel.env` como `WCM_ADMIN_TOKEN`. `token list` lo muestra con scope `admin`;
`token revoke <prefijo>` lo revoca.

## Correrlo local

```bash
# 1. gateway con una base de prueba (nunca la de producción)
cd apps/gateway
WCM_GATEWAY_DB=E:/Proyectos/_scratch/codemode-panel/gateway.sqlite bun src/cli.ts token admin-create --label local
WCM_GATEWAY_SECRET=<32+ caracteres> WCM_GATEWAY_DB=E:/Proyectos/_scratch/codemode-panel/gateway.sqlite PORT=4181 bun src/index.ts

# 2. panel (API + Vite con proxy), sin Access
cd apps/panel
WCM_ADMIN_TOKEN=wcm_admin_… WCM_ADMIN_URL=http://127.0.0.1:4181/admin bun run dev     # http://localhost:5175

# o el build, servido por el propio panel
bun run build && WCM_ADMIN_TOKEN=… WCM_ADMIN_URL=http://127.0.0.1:4181/admin PANEL_DEV_NO_ACCESS=1 bun server/index.ts
```

## Variables

| Variable | Default | |
| --- | --- | --- |
| `PANEL_LISTEN` | `127.0.0.1:4195` | `unix:/run/wefaber/codemode-panel-<slot>.sock` en la VPS |
| `WCM_ADMIN_URL` | `http://unix:/run/wefaber/codemode-gateway.sock:/admin` | socket unix o loopback; un host público se rechaza |
| `WCM_ADMIN_TOKEN` | requerido | `wcm_admin_<64 hex>` |
| `CF_ACCESS_TEAM_DOMAIN`, `CF_ACCESS_AUD` | requeridos | sin ellos no arranca |
| `PANEL_DEV_NO_ACCESS` | — | `1` sólo en desarrollo |
| `PANEL_PUBLIC_URL` | `https://codemode.wefaber.net` | logs |

## Deploy

Propuesto y no aplicado: [apps/panel/deploy/README.md](../apps/panel/deploy/README.md).
