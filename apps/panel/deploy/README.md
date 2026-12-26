# Deploy del panel (`gateway.wefaber.net`): propuesto, no aplicado

Nada de esto está instalado en la VPS. Los archivos de esta carpeta son la propuesta; el orden de abajo es lo que falta
para que quede live. Ningún paso se hace a mano sobre producción salvo los marcados **humano** (DNS, cert, Access,
secretos), que no puede hacer un workflow.

```
navegador ──https──▶ Cloudflare (proxied + Access) ──▶ nginx gateway.wefaber.net
                                                        │ proxy_pass http://unix:/run/wefaber/codemode-panel-<slot>.sock:/
                                                        ▼
                                          codemode-panel@<slot> (Bun, Elysia + GraphQL)
                                                        │ WCM_ADMIN_URL, Bearer wcm_admin_… (sólo server-side)
                                                        ▼
                                  gateway /admin/* (sólo el unix socket del gateway, nunca nginx)
                                                        │ único escritor
                                                        ▼
                                          /srv/codemode/data/gateway.sqlite
```

## Archivos

| Archivo                          | Va a                                                                            |
| -------------------------------- | ------------------------------------------------------------------------------- |
| `deploy-panel.sh`                | lo corre un workflow `deploy-panel.yml` (todavía no existe, ver paso 8)         |
| `codemode-panel@.service`        | `/etc/systemd/system/` (lo instala el script)                                   |
| `wefaber-run.conf`               | `/etc/tmpfiles.d/wefaber.conf` (lo instala el script)                           |
| `nginx-gateway.wefaber.net.conf` | `/etc/nginx/sites-available/gateway.wefaber.net` (humano, con las IPs del host) |

## Pasos, en orden

1. **Humano: DNS.** `gateway.wefaber.net` como CNAME **proxied** (nube naranja) al apex, igual que `mcp`. No tocar
   `panel.wefaber.net`: es WePanel (tailnet-only).
2. **Humano: Cloudflare Access.** Aplicación self-hosted para `gateway.wefaber.net/*` con política por email (o
   dominio) de Faku. Anotar el **Application Audience (AUD) tag** y el team domain (`<team>.cloudflareaccess.com`).
3. **Humano: certificado.** Emitir `/etc/letsencrypt/live/gateway.wefaber.net/` como los otros vhosts (DNS-01 con el
   token de zona). No hay cert hoy; el vhost no se habilita hasta tenerlo.
4. **Sockets y permisos.**
   - `/run/wefaber`: `root:www-data`, modo **0770**. El pedido decía 0750, pero con 0750 `hermes` (miembro de
     `www-data`) no puede crear el socket dentro; con 0770 sí, y nginx (`www-data`) entra igual. Lo recrea
     `systemd-tmpfiles` en cada boot (`wefaber-run.conf`), y el preflight del script le repone dueño y modo en cada
     deploy. Es compartida: ninguna unit debe declarar `RuntimeDirectory=wefaber`, porque systemd se la apropia en cada
     arranque y los demás servicios dejan de poder crear su socket (`EACCES`).
   - Socket de cada slot: `0660`, grupo `www-data`. Lo ajusta el `ExecStartPost` de la unit (y el script lo verifica).
   - `hermes` en el grupo `www-data`: `sudo usermod -aG www-data hermes` (y reloguear el runner).
5. **Token admin del gateway** (en el host que tiene la base):

   ```bash
   cd /srv/codemode/current/apps/gateway
   WCM_GATEWAY_DB=/srv/codemode/data/gateway.sqlite /opt/bun/bun src/cli.ts token admin-create --label "panel gateway.wefaber.net" --days 365
   ```

   Imprime el token una sola vez; se guarda sólo su sha256 en la tabla `tokens` con scope `admin`. Pegarlo
   directo en el env del paso 6 sin pasarlo por el chat ni por logs. Rotar: crear otro, cambiar el env, reiniciar el
   panel y `token revoke <prefijo>` del viejo.

   **Token de agente de un producto (otra cosa: el par producto+gateway).** El token de arriba es admin del panel.
   El token que usa un agente vía gateway vive en dos lugares: la tabla propia del producto (fuera de este repo;
   el producto lo emite y guarda ahí su campo `ingress`) y la tabla `tokens` del gateway, indexada por el sha256
   del mismo token. El gateway reenvía sólo `x-wcm-token-hash`; el producto busca ese hash y exige que el
   `ingress` del token coincida con el camino por el que llega el pedido. Por eso un token creado con
   `ingress=tailnet` pero alcanzado por la URL pública del catálogo responde 401 mudo, igual que un secreto
   guardado que en realidad era un token ya revocado.

   La regla: el `ingress` del token del producto tiene que ser el camino por el que el gateway llega a ese
   producto, que es la URL publicada en el catálogo. URL pública `https://…` → `public`. Host sólo-tailnet
   (`*.ts.net` o CGNAT `100.64.0.0/10`) → `tailnet`. Primero se crea el token en el producto con ese `ingress`;
   después se provisiona el mismo secreto acá (nunca se imprime):

   ```bash
   cd /srv/codemode/current/apps/gateway
   printf '%s' "$TOKEN_DEL_PRODUCTO" | WCM_GATEWAY_DB=/srv/codemode/data/gateway.sqlite /opt/bun/bun src/cli.ts \
     token provision --label "<agente>" --scopes <producto>:write --product <producto> \
     --env-out ~/deploy/env/<agente>.env
   ```

   `--product` deriva el ingress de la URL del catálogo (si lo pasás a mano y no coincide, advierte). El env queda
   600 y con `WCM_AGENT_TOKEN=…` (otro nombre con `--env-var`). Verificar el par de este lado, con el motivo
   nombrado en vez de un 401 después:

   ```bash
   WCM_GATEWAY_DB=/srv/codemode/data/gateway.sqlite /opt/bun/bun src/cli.ts token check "<label o prefijo>" --ingress public
   ```

   La mitad del producto (crear el token y su `ingress` en su base) no la toca nada de este repo: hay que hacerla
   en el repo del producto y dejar acá sólo el resultado. Límites propios por token (calls/min, bytes/día): se
   cargan en el panel (sección Tokens → Límites) o con `token limits`; vacío = límite global del gateway.

6. **Env del panel**: `~/deploy/env/codemode-panel.env` (600, fuera del repo):
   ```bash
   WCM_ADMIN_TOKEN=wcm_admin_…                       # paso 5
   CF_ACCESS_TEAM_DOMAIN=<team>.cloudflareaccess.com # paso 2
   CF_ACCESS_AUD=<aud tag>                           # paso 2
   PANEL_PUBLIC_URL=https://gateway.wefaber.net
   WCM_ADMIN_URL=http://unix:/run/wefaber/codemode-gateway.sock:/admin   # ver paso 7
   ```
   `PANEL_LISTEN` lo fija la unit por slot (`unix:/run/wefaber/codemode-panel-<slot>.sock`).
7. **`/admin` en el socket unix del gateway (implementado en el repo, issue #29; falta aplicarlo en la VPS).**
   El gateway escucha `/admin/*` si el env del slot define `WCM_ADMIN_SOCKET` (sólo sirve `/admin/*`, nunca
   rutas de agente), y el deploy ya lo deja andando de punta a punta:
   - `~/deploy/env/codemode-gateway-<slot>.env`: `WCM_ADMIN_SOCKET=/run/wefaber/codemode-gateway-<slot>.sock`.
   - `codemode-gateway@.service` (en `apps/gateway/deploy/`): `UMask=0007` (el socket nace `0770`, del mismo
     usuario que el panel, `hermes`), `ReadWritePaths=/srv/codemode/data /run/wefaber` dentro de
     `ProtectSystem=strict`, un `ExecStartPre` que borra el socket stale de un crash, y un `ExecStartPost` que
     deja `/run/wefaber/codemode-gateway.sock` apuntando al socket del slot sólo si ese slot es el live
     (`basename $(readlink /srv/codemode/current)` = `%i`). Así el symlink estable sobrevive a un reboot (sólo
     el slot live está `enable`d). Sin `WCM_ADMIN_SOCKET` el `ExecStartPost` no hace nada y sale 0: desplegar la
     unit antes de tocar el env no rompe nada.
   - `deploy-gateway.sh`: antes del switch verifica que el socket del slot ocioso responda `401` sin token, y
     después del switch hace `ln -sfn <WCM_ADMIN_SOCKET del slot live> /run/wefaber/codemode-gateway.sock` (el
     rollback lo devuelve al slot anterior). El preflight systemd también instala `wefaber-run.conf`
     (tmpfiles: `/run/wefaber` `0770 root:www-data` en cada boot) y crea el directorio, igual que el deploy del
     panel.
   - El panel ya habla por ahí (`apps/panel/server/gateway.ts` usa el `unix` de `fetch` de Bun, cubierto por
     `gateway.test.ts` contra el gateway real): `WCM_ADMIN_URL=http://unix:/run/wefaber/codemode-gateway.sock:/admin`
     (paso 6).

   **El bloque `127.0.0.1:4190` de nginx quedó eliminado del repo** (ya no hay ningún `server` loopback para
   `/admin` en docs ni scripts): no recrearlo. Si en la VPS ese `server` todavía existe, se borra recién
   **después** de verificar el socket y el panel (paso 10), y se confirma que nada escucha en el 4190.

8. **Workflow**: `.github/workflows/deploy-panel.yml` en el runner `vps-wefaber`, igual que `deploy-gateway.yml`,
   con `paths: ['apps/panel/**', 'apps/gateway/src/**', 'packages/**']`, que corra
   `bash "$GITHUB_WORKSPACE/apps/panel/deploy/deploy-panel.sh"`. Se agrega recién cuando los pasos 1 a 7 estén
   hechos; antes fallaría en el preflight.
9. **Humano: vhost.** Copiar `nginx-gateway.wefaber.net.conf` con las IPs del host, `nginx -t`, habilitar y recargar.
10. **Verificación** (no basta el workflow verde):
    - Socket admin del gateway (paso 7): `curl -s --unix-socket /run/wefaber/codemode-gateway.sock http://localhost/admin/whoami -H "Authorization: Bearer $WCM_ADMIN_TOKEN"` →
      `200` con `{"ok":true,"label":...}`; sin token → `401`; cualquier ruta no-admin por ese socket → `404`.
    - Con sesión: la sección Salud muestra el gateway y cada producto, y Tokens lista/crea/revoca sin error.
    - `curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:4190/admin/whoami` → conexión rechazada (ya no hay
      `server` en el 4190: se borró de nginx después de verificar el socket, `nginx -t` y reload).
    - `curl -sI https://gateway.wefaber.net/` → 302 a `<team>.cloudflareaccess.com` sin sesión.
    - `curl -s -o /dev/null -w '%{http_code}' https://mcp.wefaber.net/admin/whoami` → `404` (nunca 200).
    - `curl -s -o /dev/null -w '%{http_code}' --resolve gateway.wefaber.net:443:<IP del host> https://gateway.wefaber.net/graphql -X POST -H 'content-type: application/json' -d '{"query":"{me{email}}"}'` → `401` (sin JWT de Access el origen no contesta datos).

## Puertos y nombres

Sin puertos TCP nuevos en producción (y sin el 4190: eliminado, ver paso 7). Sockets:
`codemode-panel-{blue,green}.sock` y `codemode-gateway-{blue,green}.sock` + el symlink estable
`codemode-gateway.sock`. En desarrollo: `PANEL_LISTEN=127.0.0.1:4195`.
