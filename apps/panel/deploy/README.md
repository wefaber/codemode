# Deploy del panel (`codemode.wefaber.net`): propuesto, no aplicado

Nada de esto está instalado en la VPS. Los archivos de esta carpeta son la propuesta; el orden de abajo es lo que falta
para que quede live. Ningún paso se hace a mano sobre producción salvo los marcados **humano** (DNS, cert, Access,
secretos), que no puede hacer un workflow.

```
navegador ──https──▶ Cloudflare (proxied + Access) ──▶ nginx codemode.wefaber.net
                                                        │ proxy_pass http://unix:/run/wefaber/codemode-panel-<slot>.sock:/
                                                        ▼
                                          codemode-panel@<slot> (Bun, Elysia + GraphQL)
                                                        │ WCM_ADMIN_URL, Bearer wcm_admin_… (sólo server-side)
                                                        ▼
                                  gateway /admin/* (unix socket o loopback, nunca nginx público)
                                                        │ único escritor
                                                        ▼
                                          /srv/codemode/data/gateway.sqlite
```

## Archivos

| Archivo                           | Va a                                                                             |
| --------------------------------- | -------------------------------------------------------------------------------- |
| `deploy-panel.sh`                 | lo corre un workflow `deploy-panel.yml` (todavía no existe, ver paso 8)          |
| `codemode-panel@.service`         | `/etc/systemd/system/` (lo instala el script)                                    |
| `wefaber-run.conf`                | `/etc/tmpfiles.d/wefaber.conf` (lo instala el script)                            |
| `nginx-codemode.wefaber.net.conf` | `/etc/nginx/sites-available/codemode.wefaber.net` (humano, con las IPs del host) |

## Pasos, en orden

1. **Humano: DNS.** `codemode.wefaber.net` como CNAME **proxied** (nube naranja) al apex, igual que `mcp`. No tocar
   `panel.wefaber.net`: es WePanel (tailnet-only).
2. **Humano: Cloudflare Access.** Aplicación self-hosted para `codemode.wefaber.net/*` con política por email (o
   dominio) de Faku. Anotar el **Application Audience (AUD) tag** y el team domain (`<team>.cloudflareaccess.com`).
3. **Humano: certificado.** Emitir `/etc/letsencrypt/live/codemode.wefaber.net/` como los otros vhosts (DNS-01 con el
   token de zona). No hay cert hoy; el vhost no se habilita hasta tenerlo.
4. **Sockets y permisos.**
   - `/run/wefaber`: `root:www-data`, modo **0770**. El pedido decía 0750, pero con 0750 `hermes` (miembro de
     `www-data`) no puede crear el socket dentro; con 0770 sí, y nginx (`www-data`) entra igual. Lo recrea
     `systemd-tmpfiles` en cada boot (`wefaber-run.conf`).
   - Socket de cada slot: `0660`, grupo `www-data`. Lo ajusta el `ExecStartPost` de la unit (y el script lo verifica).
   - `hermes` en el grupo `www-data`: `sudo usermod -aG www-data hermes` (y reloguear el runner).
5. **Token admin del gateway** (en el host que tiene la base):
   ```bash
   cd /srv/codemode/current/apps/gateway
   WCM_GATEWAY_DB=/srv/codemode/data/gateway.sqlite /opt/bun/bun src/cli.ts token admin-create --label "panel codemode.wefaber.net" --days 365
   ```
   Imprime el token una sola vez; se guarda sólo su sha256 en la tabla `tokens` con scope `admin`. Pegarlo
   directo en el env del paso 6 sin pasarlo por el chat ni por logs. Rotar: crear otro, cambiar el env, reiniciar el
   panel y `token revoke <prefijo>` del viejo.
6. **Env del panel**: `~/deploy/env/codemode-panel.env` (600, fuera del repo):
   ```bash
   WCM_ADMIN_TOKEN=wcm_admin_…                       # paso 5
   CF_ACCESS_TEAM_DOMAIN=<team>.cloudflareaccess.com # paso 2
   CF_ACCESS_AUD=<aud tag>                           # paso 2
   PANEL_PUBLIC_URL=https://codemode.wefaber.net
   WCM_ADMIN_URL=http://unix:/run/wefaber/codemode-gateway.sock:/admin   # ver paso 7
   ```
   `PANEL_LISTEN` lo fija la unit por slot (`unix:/run/wefaber/codemode-panel-<slot>.sock`).
7. **Que el gateway escuche `/admin` en un socket.** El gateway ya lo soporta (`WCM_ADMIN_SOCKET`, sólo sirve
   `/admin/*`), pero el deploy vivo no lo configura. Propuesta para el PR que lo active (no incluida acá, para no
   tocar el deploy del gateway):
   - `~/deploy/env/codemode-gateway-<slot>.env`: `WCM_ADMIN_SOCKET=/run/wefaber/codemode-gateway-<slot>.sock`.
   - En `codemode-gateway@.service`: `UMask=0007`, `ReadWritePaths=/run/wefaber` si la unit usa
     `ProtectSystem`, y un `ExecStartPost` que deje `/run/wefaber/codemode-gateway.sock` apuntando al socket del slot
     live (`readlink /srv/codemode/current` termina en `%i`). Así el symlink estable sobrevive a un reboot.
   - En `deploy-gateway.sh`, después del switch: `ln -sfn /run/wefaber/codemode-gateway-$IDLE.sock /run/wefaber/codemode-gateway.sock`.

   **Mientras tanto** el panel puede ir por loopback: un `server` de nginx que escuche sólo `127.0.0.1:4190` y haga
   `proxy_pass http://codemode_gateway` (el upstream que el deploy del gateway ya reescribe) **sin** setear
   `X-Forwarded-For`/`X-Real-IP`, y en el env del panel `WCM_ADMIN_URL=http://127.0.0.1:4190/admin`. Si nginx
   agrega cualquiera de esos headers, el gateway contesta 404 a propósito.

8. **Workflow**: `.github/workflows/deploy-panel.yml` en el runner `vps-wefaber`, igual que `deploy-gateway.yml`,
   con `paths: ['apps/panel/**', 'apps/gateway/src/**', 'packages/**']`, que corra
   `bash "$GITHUB_WORKSPACE/apps/panel/deploy/deploy-panel.sh"`. Se agrega recién cuando los pasos 1 a 7 estén
   hechos; antes fallaría en el preflight.
9. **Humano: vhost.** Copiar `nginx-codemode.wefaber.net.conf` con las IPs del host, `nginx -t`, habilitar y recargar.
10. **Verificación** (no basta el workflow verde):
    - `curl -sI https://codemode.wefaber.net/` → 302 a `<team>.cloudflareaccess.com` sin sesión.
    - Con sesión: la sección Salud muestra el gateway y cada producto.
    - `curl -s -o /dev/null -w '%{http_code}' https://mcp.wefaber.net/admin/whoami` → `404` (nunca 200).
    - `curl -s -o /dev/null -w '%{http_code}' --resolve codemode.wefaber.net:443:<IP del host> https://codemode.wefaber.net/graphql -X POST -H 'content-type: application/json' -d '{"query":"{me{email}}"}'` → `401` (sin JWT de Access el origen no contesta datos).

## Puertos y nombres

Sin puertos TCP nuevos en producción. Sockets: `codemode-panel-{blue,green}.sock` y, cuando se active el paso 7,
`codemode-gateway-{blue,green}.sock` + el symlink `codemode-gateway.sock`. En desarrollo: `PANEL_LISTEN=127.0.0.1:4195`.
