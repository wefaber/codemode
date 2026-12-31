import { createQuickJsSandbox } from '@wefaber/codemode-sandbox-quickjs'
import { MAX_ADMIN_BODY } from './admin.ts'
import { loadConfig } from './config.ts'
import { openDb } from './db.ts'
import { createGateway } from './gateway.ts'

const config = loadConfig()
const gateway = createGateway({
  db: openDb(config.dbPath),
  config,
  sandbox: createQuickJsSandbox(),
})

// Loopback only: Nginx terminates TLS and proxies mcp.wefaber.net here (docs/PLAN.md, Task 5.1).
const server = Bun.serve({
  hostname: '127.0.0.1',
  port: config.port,
  // Agent bodies are still capped at 64 KB per route; only /admin (a spec.json) may reach 1 MB.
  maxRequestBodySize: MAX_ADMIN_BODY + 1024,
  // Bun's default kills a request after 10s, but a run may take 15s (runTimeoutMs) + grace:
  // without this the connection dies mid-run and nginx returns 502 for a run that later audits as OK.
  idleTimeout: 30,
  fetch: (request, srv) =>
    gateway.handler(request, srv.requestIP(request)?.address),
})

// The panel reaches /admin here; the socket's mode and group (nginx never needs it) are set by the deploy.
const adminServer = config.adminSocket
  ? Bun.serve({
      unix: config.adminSocket,
      maxRequestBodySize: MAX_ADMIN_BODY + 1024,
      fetch: gateway.adminHandler,
    })
  : null

console.log(
  `codemode-gateway listening on http://${server.hostname}:${server.port} (db: ${config.dbPath})${adminServer ? `; admin on unix:${config.adminSocket}` : ''}`,
)
