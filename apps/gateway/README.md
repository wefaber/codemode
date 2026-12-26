# codemode-gateway

The gateway of WeFaber Code Mode (`mcp.wefaber.net`, [SPEC §8](../../docs/SPEC.md)). One endpoint, one token, every product. It has no domain logic: it authenticates, routes, audits and budgets.

```
agent ──/mcp, /codemode/*──▶ gateway ──signed identity──▶ product /codemode/execute
                              │  search  → runs over the catalog (all visible ops, one flat list)
                              │  execute → codemode.<product>.<resource>.<verb>() is forwarded per call
                              └─ SQLite: catalog, tokens (sha256), runs (audit), budgets (calls/minute, bytes/day)
```

## Routes

| Route                                             | Auth   | What                                                                                                                         |
| ------------------------------------------------- | ------ | ---------------------------------------------------------------------------------------------------------------------------- |
| `POST /mcp`                                       | Bearer | Streamable HTTP MCP, exactly `search` and `execute` (R2)                                                                     |
| `POST /codemode/search`, `POST /codemode/execute` | Bearer | Plain HTTP, `{ "code": "..." }` → [SPEC §6](../../docs/SPEC.md) response, plus `x-wcm-run-id`                                |
| `GET /catalog`                                    | Bearer | Products and operation counts the token can use. Product URLs never leave the gateway                                        |
| `GET /catalog/changes?since=YYYY-MM-DD&product=`  | Bearer | The change log (added, deprecated, undeprecated, removed) the token can see, oldest first. For apps without a model          |
| `/.well-known/oauth-*`, `/oauth/*`                | none   | OAuth 2.1 front door for connectors with sign-in (claude.ai). Only when `WCM_PUBLIC_URL` is set. See _OAuth_ below           |
| `GET /health`, `GET /ready`                       | none   | `{"ok":true}`; ready also checks the database                                                                                |
| `/admin/*`                                        | Admin  | JSON for the panel ([D6](../../docs/DECISIONS.md), [docs/PANEL.md](../../docs/PANEL.md)). Local only: 404 from anywhere else |

`search` receives `spec = { products: { <name>: { version, types } }, ops: [{ id, scope, summary, input, output }], changes }`, already limited to the scopes of the token (R5). `execute` only has the operations the token can use; the rest do not exist in the sandbox.

## Telling agents what changed

`catalog publish` compares the new spec with the one on record and writes the difference to the change log
(`op_changes`) in the same transaction: an op that appears is `added`, a new or changed `deprecated` mark is
`deprecated`, a dropped mark is `undeprecated`, an op that disappears is `removed` (with its last mark). Nobody
writes the log by hand. Agents see it in three places, at a small cost in tokens:

1. **`initialize`**: one line after the instructions, only when something moved: ops added or removed in the last
   14 days and every op deprecated now, for the token's scopes. At most six names, the rest counted.
2. **`search`**: ops carry `addedAt` (`YYYY-MM-DD`), `new: true` for two weeks, and the product's `deprecated:
   { replacedBy, sunset, reason }`. `spec.changes` holds the newest 200 entries, oldest first.
3. **`execute`**: a call to a deprecated op still works, and the run's `logs` say so once with the replacement and
   the sunset, so the next run can switch.

Apps that integrate without a model read `GET /catalog/changes`. Ops published before the log existed have no
`addedAt`. `catalog restore` does not announce a product it did not have as new: the manifest carries no log.

## How `execute` reaches a product

Each call `await codemode.todo.items.create({ ... })` becomes one `POST <product url>/codemode/execute` with the code `return await codemode.todo.items.create({...})` and a signed identity. The product validates the input and applies the scope again, so a product keeps working the same behind the gateway or directly.

A product may instead publish a unix-socket URL (`http://unix:/run/wefaber/<app>.sock`): `execute` calls and the `/health`/`/ready` probes then go over that socket via Bun's fetch `unix` option, with no loopback TCP port. http(s) products are unchanged.

- A product that is down, slow (over `WCM_PRODUCT_TIMEOUT_MS`) or answering 5xx → `PRODUCT_UNAVAILABLE`; the gateway and the other products keep serving.
- A product that announces another major in `x-wcm-spec-version` than the catalog knows → `SPEC_MISMATCH` (R8).
- A product that rejects the signed identity → `HOST_ERROR` to the agent, the cause only in the server log.
- Errors of the product (`NOT_FOUND`, `VALIDATION`, `FORBIDDEN`...) keep their code: the code can branch on `e.code`, and uncaught, the run fails with that same code (SPEC R12), so an agent can tell the user what went wrong. `CODE_ERROR` is only for mistakes in the agent's own code.
- A product result that the product truncated is `LIMIT_REACHED`: ask for less.

### Identity a product receives

`x-wcm-via: gateway`, `x-wcm-token-hash`, `x-wcm-scopes`, `x-wcm-agent`, `x-wcm-run-id` (the same for every call of one run, so the product ties its audit row to the gateway's), `x-wcm-timestamp` and `x-wcm-signature` (HMAC-SHA256 over those fields with `WCM_GATEWAY_SECRET`). A product accepts them only through `verifyIdentity(secret, request.headers)` from `@wefaber/codemode-mcp` ([`identity.ts`](../../packages/mcp/src/identity.ts); [how a product wires it](../../packages/mcp/README.md#behind-the-gateway)): bad signature, other secret or a timestamp more than 60 s off is `null` → `UNAUTHENTICATED`. The agent's token never reaches a product, only its hash.

## Configuration

| Variable                 | Default             |                                                                                       |
| ------------------------ | ------------------- | ------------------------------------------------------------------------------------- |
| `WCM_GATEWAY_SECRET`     | required, 32+ chars | HMAC key shared with the products. Lives in `~/deploy/env/`, never in the repo        |
| `WCM_GATEWAY_DB`         | `./gateway.sqlite`  | SQLite file (`/srv/codemode/data/gateway.sqlite` on the VPS)                          |
| `PORT`                   | `4171`              | Listens on `127.0.0.1` only; Nginx proxies                                            |
| `WCM_RUN_TIMEOUT_MS`     | `15000`             | Whole run, including the product calls inside it (a product run alone may take 5 s)   |
| `WCM_PRODUCT_TIMEOUT_MS` | `10000`             | One call to a product                                                                 |
| `WCM_RUNS_PER_MINUTE`    | `60`                | Runs per token, in memory                                                             |
| `WCM_CALLS_PER_MINUTE`   | `600`               | Calls to products per token, across its runs, in SQLite; over it, `RATE_LIMITED`      |
| `WCM_MAX_BYTES_PER_DAY`  | `10485760`          | Result bytes per token per day; over it, `RATE_LIMITED`                               |
| `WCM_PUBLIC_URL`         | unset               | Public origin (`https://mcp.wefaber.net`). Turns on the OAuth front door              |
| `WCM_OAUTH_REDIRECTS`    | unset               | Extra exact redirect URIs, comma separated, besides the Claude callbacks and loopback |
| `WCM_ADMIN_SOCKET`       | unset               | Unix socket that serves only `/admin/*` for the panel (D6)                            |

## OAuth (connectors with sign-in)

claude.ai, Claude Desktop and mobile reserve the `Authorization` header for their own OAuth flow, so a fixed bearer
token cannot be configured there. With `WCM_PUBLIC_URL` set, the gateway is also an OAuth 2.1 authorization server
for its own `/mcp`, the same model as wegraph's ADR 0006 phase A:

1. Add `https://mcp.wefaber.net/mcp` as a custom connector, with no client id or secret.
2. `/mcp` answers 401 with `WWW-Authenticate: Bearer resource_metadata=…`; the client reads
   `/.well-known/oauth-protected-resource` and `/.well-known/oauth-authorization-server` and registers itself
   (`/oauth/register`, RFC 7591, public client).
3. `/oauth/authorize` shows one form: paste an existing gateway token (`token create` / `token provision`) once.
4. Every OAuth token from that grant **acts as that parent token**: same hash, scopes, budgets and product pairs, so
   products see nothing new. Revoking the parent revokes every grant on the next request.

Details: PKCE S256 only; codes live 60 s and are single use; access tokens 1 h; refresh tokens 30 days, rotated on
every use; codes and tokens are stored as sha256 only (tables `oauth_clients`, `oauth_codes`, `oauth_grants`).
Redirects are allowlisted: `https://claude.ai/api/mcp/auth_callback`, `https://claude.com/api/mcp/auth_callback`,
loopback `http://localhost|127.0.0.1:<any port>/callback` (Claude Code) and `WCM_OAUTH_REDIRECTS`. Failed pastes are
rate limited in memory (20 per 10 minutes, global, no address kept). Bearer tokens keep working unchanged.

Give the connector a token of its own (`token create --label claude-connector --scopes …`), so revoking it cuts only
Claude.

## Admin (on the host that holds the database)

```bash
bun src/cli.ts catalog publish ./spec.json --url https://checklist.wefaber.net [--accept-major]
bun src/cli.ts catalog list
bun src/cli.ts token create --label hermes --scopes checklist:write,wegraph:read [--days 90] [--calls-per-minute 60] [--bytes-per-day 1048576]
echo "$OLD_PRODUCT_TOKEN" | bun src/cli.ts token import --label "mychecklist agent" --scopes checklist:write
bun src/cli.ts token provision --label "mychecklist agent" --scopes checklist:write --ingress public|tailnet \
  [--product checklist] [--days 90] [--token-file <path>] [--env-out ~/deploy/env/<agent>.env]
bun src/cli.ts token check <token|hash|hash-prefix|label> [--ingress public|tailnet]
bun src/cli.ts token limits <hash-prefix> [--calls-per-minute N|none] [--bytes-per-day N|none] [--ingress public|tailnet|none]
bun src/cli.ts token list
bun src/cli.ts token revoke <hash-prefix>
bun src/cli.ts token admin-create --label panel [--days 365]   # for the panel process (D6), scope `admin`
```

`catalog publish` validates the spec (ids, scopes, semver), because the gateway builds code and routes from it. A different major than the one on record is refused without `--accept-major`: agents code against the old shape. `token create` prints the token once; only its sha256 is stored. `token import` registers a token a product already issued (`mck_…`) so it keeps working.

Per-token caps (#30) are optional columns on the token row (`calls_per_minute`, `bytes_per_day`): set at `create`/`import`/`provision`, changed later with `token limits` (CLI), the panel's Límites dialog or `POST /admin/tokens/limits`. A number is that token's own cap; `none`/`null` clears it back to the global env limit (`WCM_CALLS_PER_MINUTE`, `WCM_MAX_BYTES_PER_DAY`) — the per-token value, when set, is the one enforced. Panel changes are audited in `runs` (`kind=admin`, `ops=["tokens.limits"]`).

### Agent tokens are a pair: product + gateway (#32)

A token an agent uses through the gateway exists in **two** places: the product's own token table (outside this repo — each product issues and stores it there, including the `ingress` that token must present) and this gateway's `tokens` table, keyed by the same token's sha256. The gateway forwards only `x-wcm-token-hash`; the product looks the hash up and requires the token's `ingress` to match the path the gateway's call arrives on. Two failure modes follow, and both used to surface as a mute `UNAUTHENTICATED`: the stored secret belongs to a token that was revoked (on either side), and the product token was created with `ingress=tailnet` while the gateway reaches the product over its public URL.

The gateway half of the fix is `token provision`: create the token **in the product first**, with the ingress the product will require, then provision the same plain secret here. The rule for that ingress is just "how does this gateway reach the product?", which is whatever URL the catalog holds for it: a public `https://…` URL means `public`; a tailnet-only host (`*.ts.net`, CGNAT) means `tailnet`. `token provision --product <name>` derives it from the catalog URL when `--ingress` is omitted (and warns loudly when an explicit value disagrees). Provision imports or refreshes the gateway row (re-running it fixes label/scopes/expiry/limits/ingress and un-revokes this side), records the expected ingress on the token, and with `--env-out` writes the secret to that env file with mode 600 (`WCM_AGENT_TOKEN` by default). It never prints the token. **The product half — creating the token and its `ingress` in the product's database — lives in the product's repo and is not done by anything here.**

`token check <selector> [--ingress public|tailnet]` (and `GET /admin/tokens/check?prefix=…&ingress=…`) verifies this side of the pair on demand: it resolves the token by plain token, hash, hash prefix or exact label and reports revoked/expired state plus the recorded ingress against the expected one, exiting non-zero with the reason named instead of letting it fail later as `UNAUTHENTICATED` in a run. `deploy-gateway.sh` runs it in preflight when `CODEMODE_TOKEN_CHECK` (and optionally `CODEMODE_TOKEN_INGRESS`) is set; unset, deploys behave exactly as before.

### Export, restore and scheduled backup (#18 follow-up, D7)

The gateway's only state is `gateway.sqlite` on this host: catalog, tokens and audit `runs`. During the 2026-12-02 outage a replacement gateway came up against an empty database — `products: 0`, and every existing token stopped working, because the products and tokens lived nowhere else. The portable mechanism below exists so a fresh host can be rebuilt from a manifest instead of from memory.

**Why restoring a hash restores the token.** Lookup is `sha256Hex(candidate) === token_hash` (`tokens.ts`, `authenticate`): unsalted sha256 of the presented plain token, compared to the stored hash — no salt, no pepper, no secret involved. So whoever presents the original plain token again still authenticates after a restore, and the manifest never needs (and never contains) a plain token. A hash by itself still cannot log in — the gateway hashes what is presented — but treat manifest files as sensitive anyway: they carry every token's hash, label, scopes and caps.

```bash
bun src/cli.ts catalog export [--out <manifest.json>]     # stdout, or a mode-600 file
bun src/cli.ts catalog restore --from-manifest <manifest.json> [--accept-major]
bun src/cli.ts token restore --from-manifest <manifest.json>    # tokens only, products untouched
bun src/cli.ts db backup --out <copy.sqlite>               # consistent VACUUM INTO copy (never cp a live WAL db)
```

- **Manifest shape** (`version: 1`): `products[]` is `{spec, url}` per product — exactly what `catalog publish` consumes, replayed through the same publish on restore (specs re-validated; a conflicting major still needs `--accept-major`). `tokens[]` is `{label, hash, scopes, expiresAt, revoked, ingress, callsPerMinute, bytesPerDay}` per token, admin tokens included, restored through the token store's hash-based upsert. **Idempotent**: re-running a restore updates the same rows in place.
- **What it deliberately does not cover**: audit `runs` and the budget counters (`usage`, `call_usage`) are lost in a contingency restore — accepted by D7. `db backup` (below) is the full-fidelity copy that keeps them. Plain tokens are never in the manifest (they are never stored anywhere by the gateway); `WCM_GATEWAY_SECRET` lives in the env file, not the manifest.
- **Contingency restore on a fresh host**: point `WCM_GATEWAY_DB` at the new empty sqlite file, run `catalog restore --from-manifest <manifest.json>`, start the gateway, and sanity-check with `catalog list` + `token check`. Agents keep working with the tokens they already hold.

**Scheduled backup.** [`deploy/codemode-gateway-backup.timer`](deploy/codemode-gateway-backup.timer) runs [`deploy/backup-gateway.sh`](deploy/backup-gateway.sh) daily (persistent: a missed run fires at boot), writing a timestamped manifest **and** a `VACUUM INTO` copy into a staging directory. Install on the VPS:

```bash
sudo install -m644 apps/gateway/deploy/codemode-gateway-backup.service apps/gateway/deploy/codemode-gateway-backup.timer /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now codemode-gateway-backup.timer
# optional, no secrets in it: ~/deploy/env/codemode-gateway-backup.env
#   WCM_BACKUP_DIR=/srv/codemode/data/backups   (default; must stay under a ReadWritePaths entry of the unit)
#   WCM_GATEWAY_DB=/srv/codemode/data/gateway.sqlite
#   WCM_BACKUP_KEEP_DAYS=14                     (0 keeps everything)
```

**Off-VPS copy is an operator step, on purpose.** The timer lands files only in a local staging directory; no host, credential or key is configured in the units or the script. Copy that directory off the box on a schedule the operator owns (for example an rsync/SSH or restic job run _from the receiving host_, reading this staging dir over SSH/tailnet), and rehearse `catalog restore` from a copied manifest before trusting it. A backup that has never been restored is a hope, not a backup.

### `/admin` (D6)

Answers only to a process on the same host: loopback TCP with none of `x-forwarded-for`, `x-real-ip`, `forwarded`,
`cf-connecting-ip` (what nginx or Cloudflare add), or the `WCM_ADMIN_SOCKET` unix socket. Anything else gets the same
`404` as an unknown route. It also needs `Authorization: Bearer wcm_admin_…`: an admin token never authenticates an
agent route, and an agent token never opens `/admin`. Mutations call the same catalog and token store as this CLI.

## Deploy

On the VPS, blue/green, from `main` only: `.github/workflows/deploy-gateway.yml` runs
[`deploy/deploy-gateway.sh`](deploy/deploy-gateway.sh) on the `vps-wefaber` self-hosted runner
(push touching `apps/gateway/**` or `packages/**`, or `workflow_dispatch`). Nothing is copied by hand.

```
release  /srv/codemode/releases/<utc-stamp>-<sha>     one checkout + bun install per deploy
slots    /srv/codemode/{blue,green} -> release        codemode-gateway@<slot>.service, PORT 4191/4192
live     /srv/codemode/current      -> slot          what nginx proxies
data     /srv/codemode/data/gateway.sqlite           shared by both slots
env      ~/deploy/env/codemode-gateway.env           WCM_GATEWAY_SECRET + WCM_GATEWAY_DB (600, never in the repo)
         ~/deploy/env/codemode-gateway-<slot>.env    PORT of that slot (+ WCM_ADMIN_SOCKET, see below)
admin    /run/wefaber/codemode-gateway-<slot>.sock   /admin only, when the slot env sets WCM_ADMIN_SOCKET
         /run/wefaber/codemode-gateway.sock          stable symlink -> live slot's socket (what the panel dials)
```

The deploy starts the new release in the **idle** slot, requires `GET /health` **and** `GET /ready` to
answer `200` with `ok:true` on that slot's loopback port, and only then repoints `current` and the
nginx upstream (`/etc/nginx/sites-available/mcp.wefaber.net`, one `server` line) plus a reload. The
slot that was live stays up, so a failure at any step is an automatic rollback — `current` back,
upstream back, idle slot stopped, failed release deleted — with the failing slot's log in the run.
`4171`/`4172`, the numbers this file used to name, are taken by tabula on this host, hence `4191`/`4192`.

Rehearsal (no production): the script reads `CODEMODE_ROOT`, `CODEMODE_ENVDIR`, `CODEMODE_NGINX_CONF`,
`CODEMODE_NGINX_ENABLED`, `CODEMODE_PUBLIC_URL` and `CODEMODE_SLOT_RUNNER=direct`, so a scratch root
can exercise the whole flow — including a forced failure — before touching the VPS.

`deploy/codemode-gateway@.service` and `deploy/nginx-mcp.wefaber.net.conf` are the templates; the
script installs the unit if the host lacks it.

**Admin socket (paso 7, issue #29).** When a slot env sets `WCM_ADMIN_SOCKET=/run/wefaber/codemode-gateway-<slot>.sock`, the gateway serves only `/admin/*` on that unix socket (no TCP port, no nginx) and the panel dials the stable symlink `/run/wefaber/codemode-gateway.sock` (`WCM_ADMIN_URL=http://unix:/run/wefaber/codemode-gateway.sock:/admin` in the panel env). The unit creates the socket `0770` (`UMask=0007`; panel and gateway run as the same user) and writes under `ProtectSystem=strict` via `ReadWritePaths=/srv/codemode/data /run/wefaber`. `deploy-gateway.sh` health-checks the idle slot's socket (401 without a token) before switching, repoints the stable symlink at the switch and restores it on rollback; its systemd preflight also installs the shared `/etc/tmpfiles.d/wefaber.conf` so `/run/wefaber` `0770 root:www-data` comes back after a reboot. The unit's `ExecStartPost` recreates the stable symlink at boot, but only when its own slot is the live one (`/srv/codemode/current`). Until a slot env defines `WCM_ADMIN_SOCKET`, `/admin` stays loopback-TCP only and all of this is a no-op — setting the variable is a live-host step (see `apps/panel/deploy/README.md`, paso 7).

**Reboots.** Only the live slot is `enable`d in systemd (the deploy enables the new live slot and disables the old one after the switch), so a host reboot brings the gateway back on its own. Before this, a reboot left both slots stopped and nginx answered 502.

**What Cloudflare does in front.** `mcp.wefaber.net` is a proxied CNAME to the apex (this VPS), and the route `mcp.wefaber.net/*` runs the Worker `mcp-failover`, which falls back to the tunnel `mcp-pc` when the origin errors. If the gateway is down, the symptom is therefore a Cloudflare `530` (error 1033) rather than a `502`: on the VPS check `systemctl is-active codemode-gateway@<slot>` and `curl -s http://127.0.0.1:<PORT of the slot>/health` first.

## Budgets

Per token, three limits, all answering `RATE_LIMITED`: runs per minute (in memory), calls to products per minute and result bytes per day (both in SQLite, tables `call_usage` and `usage`). Each forwarded call counts one, whichever product serves it; a call over the limit fails inside the code (catchable, `RATE_LIMITED` in the message) and never reaches the product. The window is a fixed calendar minute: a token can spend its limit at the end of one minute and again at the start of the next. The default of 600 is 10 calls per second sustained: one run is capped at 50 calls (R6) and 60 runs per minute could make 3000, so 600 is a real ceiling (a maximal run uses 8% of it) and still lets ~60 average runs of 10 calls through. Raise it per deployment with `WCM_CALLS_PER_MINUTE`.

A token may carry its own caps instead (#30: columns `calls_per_minute` / `bytes_per_day` on `tokens`, `NULL` = no own cap). Where the gateway enforces calls/minute and bytes/day it reads the token's own value first and only falls back to the global env limit when the token has none — so a low cap limits exactly that token (`RATE_LIMITED`, other tokens untouched), and a higher one deliberately raises that token above the deployment default. Runs per minute stays global-only. Bytes/day tracking already existed (`usage` table fed from audit rows), so no new accounting was needed.

## Not done yet

- **Clef ranking** (D4) is not part of this: `search` returns what the code filters.
