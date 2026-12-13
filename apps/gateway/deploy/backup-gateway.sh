#!/usr/bin/env bash
# Scheduled off-VPS backup of the gateway state (#18 follow-up, ADR D7).
#
# Produces, in $WCM_BACKUP_DIR, on every run:
#   gateway-manifest-<utc-stamp>.json   catalog + tokens (hashes only) via `catalog export`
#   gateway-<utc-stamp>.sqlite          consistent copy via `db backup` (SQLite VACUUM INTO)
#
# The manifest is the portable contingency restore (catalog restore --from-manifest); the SQLite copy is
# the full-fidelity one (it also keeps the audit `runs` rows and budget counters the manifest drops).
# NEVER copy gateway.sqlite with cp/rsync while the gateway holds it open (WAL): the file copy can be
# torn. VACUUM INTO is the safe mechanism and is what `db backup` runs.
#
# Configuration (env, see codemode-gateway-backup.service — no hosts or credentials live here):
#   WCM_GATEWAY_DB      source database       (default /srv/codemode/data/gateway.sqlite)
#   WCM_BACKUP_DIR      destination directory (default /srv/codemode/data/backups)
#   WCM_BACKUP_KEEP_DAYS  prune local copies older than this many days (default 14; set 0 to keep all)
#   WCM_GATEWAY_CLI     cli.ts path           (default /srv/codemode/current/apps/gateway/src/cli.ts)
#   BUN                 bun binary            (default /opt/bun/bun)
#
# Off-box copy is an OPERATOR step, deliberately not embedded here: this script only lands files in a
# local directory. Copy that directory somewhere off the VPS (e.g. rsync over SSH/tailnet to a host the
# operator controls, or a restic/rclone job) — embedding a destination host or key in the repo would
# either leak a credential or silently stop working when it rotates. See apps/gateway/README.md.

set -euo pipefail

DB="${WCM_GATEWAY_DB:-/srv/codemode/data/gateway.sqlite}"
DEST="${WCM_BACKUP_DIR:-/srv/codemode/data/backups}"
KEEP_DAYS="${WCM_BACKUP_KEEP_DAYS:-14}"
CLI="${WCM_GATEWAY_CLI:-/srv/codemode/current/apps/gateway/src/cli.ts}"
BUN="${BUN:-/opt/bun/bun}"

[ -x "$BUN" ] || { printf 'no existe el binario de bun: %s\n' "$BUN" >&2; exit 1; }
[ -f "$CLI" ] || { printf 'no existe el CLI del gateway: %s\n' "$CLI" >&2; exit 1; }
[ -f "$DB" ] || { printf 'no existe la base del gateway: %s\n' "$DB" >&2; exit 1; }

mkdir -p "$DEST"
chmod 700 "$DEST" || true

STAMP=$(date -u +%Y%m%dT%H%M%SZ)
MANIFEST="$DEST/gateway-manifest-$STAMP.json"
COPY="$DEST/gateway-$STAMP.sqlite"

printf 'backup del gateway -> %s\n' "$DEST"
WCM_GATEWAY_DB="$DB" "$BUN" "$CLI" catalog export --out "$MANIFEST"
WCM_GATEWAY_DB="$DB" "$BUN" "$CLI" db backup --out "$COPY"
printf 'manifest: %s\ncopia sqlite: %s\n' "$MANIFEST" "$COPY"

if [ "$KEEP_DAYS" != "0" ]; then
  find "$DEST" -maxdepth 1 -type f \
    \( -name 'gateway-manifest-*.json' -o -name 'gateway-2*.sqlite' \) \
    -mtime "+$KEEP_DAYS" -print -delete || true
fi
