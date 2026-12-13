import pkg from '../package.json' with { type: 'json' }
import { createAccessVerifier } from './access.ts'
import { createApp } from './app.ts'
import { loadConfig } from './config.ts'
import { createGatewayClient } from './gateway.ts'

const config = loadConfig(process.env, pkg.version)
const gateway = createGatewayClient({
  baseUrl: config.gateway.baseUrl,
  socket: config.gateway.socket,
  token: config.adminToken,
})
const identify =
  config.access.mode === 'cloudflare'
    ? createAccessVerifier(config.access)
    : async () => ({ email: 'desarrollo (sin Access)' })

const app = createApp({
  gateway,
  identify,
  version: config.version,
  production: config.access.mode === 'cloudflare',
})

// Elysia on Bun.serve: `unix` for a socket (VPS), hostname + port in development.
const server = Bun.serve({ ...config.listen, fetch: app.fetch })

console.log(
  JSON.stringify({
    msg: 'codemode-panel listening',
    on:
      'unix' in config.listen
        ? `unix:${config.listen.unix}`
        : `http://${server.hostname}:${server.port}`,
    public: config.publicUrl,
    gateway: config.gateway.socket
      ? `unix:${config.gateway.socket}`
      : config.gateway.baseUrl,
    access: config.access.mode,
    version: config.version,
  }),
)

const shutdown = () => {
  void server.stop()
  process.exit(0)
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
