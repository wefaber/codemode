#!/usr/bin/env bash
# Blue/green deploy of the Code Mode panel (gateway.wefaber.net). PROPOSED with D6: no workflow calls it yet, and
# it must not run until the human steps in apps/panel/deploy/README.md are done (DNS, cert, Access, env, tmpfiles).
#
# Same shape as apps/gateway/deploy/deploy-gateway.sh, on unix sockets instead of ports:
#   release  /srv/codemode-panel/releases/<stamp>-<sha>   checkout + bun install + vite build
#   slots    /srv/codemode-panel/{blue,green} -> release   codemode-panel@<slot>.service
#   socket   /run/wefaber/codemode-panel-<slot>.sock       0660, group www-data
#   live     /srv/codemode-panel/current -> slot           and the socket in the vhost's proxy_pass
# The slot that was live keeps running, so a rollback is two writes and a reload.

set -euo pipefail

ROOT=${PANEL_ROOT:-/srv/codemode-panel}
RUNDIR=${PANEL_RUNDIR:-/run/wefaber}
CONF=${PANEL_NGINX_CONF:-/etc/nginx/sites-available/gateway.wefaber.net}
ENABLED=${PANEL_NGINX_ENABLED:-/etc/nginx/sites-enabled/gateway.wefaber.net}
PUBLIC_URL=${PANEL_PUBLIC_URL:-https://gateway.wefaber.net}
ENVFILE=${PANEL_ENVFILE:-/home/hermes/deploy/env/codemode-panel.env}
BUN=${PANEL_BUN:-/opt/bun/bun}
KEEP_RELEASES=${PANEL_KEEP_RELEASES:-5}

REPO=${GITHUB_WORKSPACE:-$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../../.." && pwd)}
RELEASE="$ROOT/releases/$(date -u +%Y%m%d-%H%M%S)-$(git -C "$REPO" rev-parse --short=8 HEAD)"
STEP=preflight
SWITCHED=0
SUCCESS=0

log() { printf '\n== %s\n' "$*"; }
die() { printf '::error::%s\n' "$*" >&2; exit 1; }

LIVE=$(basename -- "$(readlink "$ROOT/current" 2>/dev/null || echo blue)")
case "$LIVE" in blue | green) ;; *) LIVE=blue ;; esac
IDLE=$([ "$LIVE" = blue ] && echo green || echo blue)
OLD_TARGET=$(readlink "$ROOT/current" 2>/dev/null || true)
SOCK="$RUNDIR/codemode-panel-$IDLE.sock"

switch_nginx() {  # rewrite the slot in proxy_pass; no-op until the vhost is enabled
  local slot=$1
  [ -L "$ENABLED" ] || { log "nginx no habilitado: el vhost queda como está"; return 0; }
  sudo -n sed -E -i "s#(codemode-panel-)(blue|green)(\.sock)#\1${slot}\3#" "$CONF"
  sudo -n nginx -t || die "nginx -t rechaza $CONF"
  sudo -n systemctl reload nginx
}

point_current() {
  local target=$1 tmp="$ROOT/.current.$$"
  ln -sfn "$target" "$tmp"
  mv -Tf "$tmp" "$ROOT/current"
}

wait_healthy() {  # GET /<what> over the slot's socket, 30 s
  local what=$1 body attempt
  for attempt in $(seq 1 30); do
    body=$(curl -s --unix-socket "$SOCK" "http://localhost/$what" || true)
    case "$body" in *'"ok":true'*) return 0 ;; esac
    sleep 1
  done
  printf '   /%s no quedó sano en 30s: %.160s\n' "$what" "${body:-sin respuesta}" >&2
  return 1
}

on_exit() {
  local code=$?
  [ "$SUCCESS" = 1 ] && return 0
  [ "$code" -eq 0 ] && return 0
  trap - EXIT
  printf '\n::error::deploy del panel falló en "%s" (exit %s). Rollback al slot %s.\n' "$STEP" "$code" "$LIVE" >&2
  sudo -n journalctl -u "codemode-panel@$IDLE.service" -n 8 --no-pager 2>&1 | sed 's/^/   /' >&2 || true
  if [ "$SWITCHED" = 1 ]; then
    point_current "$OLD_TARGET" || true
    switch_nginx "$LIVE" || true
  fi
  sudo -n systemctl stop "codemode-panel@$IDLE.service" || true
  [ -d "$RELEASE" ] && rm -rf "$RELEASE"
  exit "$code"
}
trap on_exit EXIT

log 1/7 preflight
[ -x "$BUN" ] || die "no existe $BUN"
[ -d "$REPO/apps/panel" ] || die "$REPO no parece el repo codemode"
[ -f "$ENVFILE" ] || die "falta $ENVFILE (WCM_ADMIN_TOKEN, CF_ACCESS_*, WCM_ADMIN_URL)"
for var in WCM_ADMIN_TOKEN CF_ACCESS_TEAM_DOMAIN CF_ACCESS_AUD; do
  grep -q "^$var=" "$ENVFILE" || die "$ENVFILE no define $var"
done
# La raíz del deploy vive en /srv (de root) y el resto del script escribe ahí sin sudo: se crea una vez, acá.
# Sin esto el primer deploy moría en el paso 2 con "mkdir: Permission denied" después de pasar el preflight.
if ! mkdir -p "$ROOT/releases" 2>/dev/null; then
  sudo -n true || die "no hay sudo sin contraseña para $(id -un): no puedo crear $ROOT"
  sudo -n install -d -o "$(id -un)" -g "$(id -gn)" -m 0755 "$ROOT" "$ROOT/releases"
fi
[ -w "$ROOT/releases" ] || die "$ROOT/releases no es escribible por $(id -un) (dueño $(stat -c '%U:%G %a' "$ROOT/releases" 2>/dev/null || echo '?'))"
[ -w "$ROOT" ] || sudo -n install -d -o "$(id -un)" -g "$(id -gn)" -m 0755 "$ROOT"
[ -d "$RUNDIR" ] || sudo -n install -d -o root -g www-data -m 0770 "$RUNDIR"
# /srv es de root: el runner tiene que escribir $ROOT (symlinks blue/green/current del paso 3) y $ROOT/releases.
# `install -d` sólo cambia el dueño del directorio final, así que $ROOT se asegura aparte: si queda root:root,
# el `ln` del paso 3 muere con "Permission denied" aunque releases sea del usuario.
[ -w "$ROOT" ] || sudo -n install -d -o "$(id -un)" -g "$(id -gn)" -m 0755 "$ROOT"
[ -d "$ROOT/releases" ] || sudo -n install -d -o "$(id -un)" -g "$(id -gn)" -m 0755 "$ROOT/releases"
[ -w "$ROOT" ] || die "$ROOT no es escribible por $(id -un)"
[ -w "$ROOT/releases" ] || die "$ROOT/releases no es escribible por $(id -un)"
id -nG | tr ' ' '\n' | grep -qx www-data || die "$(id -un) no está en el grupo www-data (nginx no podría leer el socket)"
sudo -n install -o root -g root -m 644 "$REPO/apps/panel/deploy/codemode-panel@.service" /etc/systemd/system/codemode-panel@.service
sudo -n install -o root -g root -m 644 "$REPO/apps/panel/deploy/wefaber-run.conf" /etc/tmpfiles.d/wefaber.conf
sudo -n systemctl daemon-reload
printf '   live=%s idle=%s socket=%s release=%s\n' "$LIVE" "$IDLE" "$SOCK" "$(basename "$RELEASE")"

log 2/7 preparar el release
STEP="build del release"
mkdir -p "$RELEASE"
rsync -a --delete --exclude .git --exclude node_modules "$REPO/" "$RELEASE/"
(cd "$RELEASE" && "$BUN" install --frozen-lockfile && cd apps/panel && "$BUN" run build)

log 3/7 apuntar el slot ocioso al release
STEP="apuntar el slot $IDLE al release"
ln -sfn "$RELEASE" "$ROOT/.$IDLE.$$"
mv -Tf "$ROOT/.$IDLE.$$" "$ROOT/$IDLE"

log 4/7 arrancar el slot $IDLE
STEP="arranque del slot $IDLE"
sudo -n systemctl restart "codemode-panel@$IDLE.service"

log 5/7 health check del slot $IDLE por su socket
STEP="health check del slot $IDLE"
wait_healthy health || die "el slot $IDLE no responde /health"
wait_healthy ready || die "el slot $IDLE no llega al gateway (/ready): revisá WCM_ADMIN_URL y el token admin"
[ "$(stat -c '%G %a' "$SOCK")" = "www-data 660" ] || die "$SOCK no quedó 0660 www-data"

log 6/7 switch a $IDLE
STEP="switch a $IDLE"
SWITCHED=1
point_current "$ROOT/$IDLE"
switch_nginx "$IDLE"
sudo -n systemctl enable "codemode-panel@$IDLE.service"
sudo -n systemctl disable "codemode-panel@$LIVE.service" || true

log 7/7 verificación pública
STEP="verificación pública"
if [ -L "$ENABLED" ]; then
  # Detrás de Access la raíz pide login: un 302 a cloudflareaccess.com también prueba que el vhost responde.
  code=$(curl -s -o /dev/null -m 10 -w '%{http_code}' "$PUBLIC_URL/health" || true)
  case "$code" in 200 | 302) printf '   %s/health responde %s\n' "$PUBLIC_URL" "$code" ;; *) die "$PUBLIC_URL/health respondió $code" ;; esac
else
  printf '   vhost no habilitado: verificado sólo por el socket\n'
fi

SUCCESS=1
printf '\nDeploy ok: %s en el slot %s. El slot %s sigue arriba para rollback.\n' "$(basename "$RELEASE")" "$IDLE" "$LIVE"

KEEP_PATHS=""
for keep in blue green current; do
  target=$(readlink -f "$ROOT/$keep" 2>/dev/null || true)
  [ -n "$target" ] && KEEP_PATHS="$KEEP_PATHS $target"
done
idx=0
while IFS= read -r dir; do
  idx=$((idx + 1))
  [ "$idx" -le "$KEEP_RELEASES" ] && continue
  case " $KEEP_PATHS " in *" $dir "*) continue ;; esac
  rm -rf "$dir"
done < <(find "$ROOT/releases" -maxdepth 1 -mindepth 1 -type d -printf '%T@ %p\n' | sort -rn | cut -d' ' -f2-)
