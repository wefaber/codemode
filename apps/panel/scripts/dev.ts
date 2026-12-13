// Development: the panel API (Bun, without Cloudflare Access) and Vite with its proxy, side by side.
// Needs a gateway with an admin token: WCM_ADMIN_URL=http://127.0.0.1:<port>/admin and WCM_ADMIN_TOKEN in the env.
const env = {
  ...process.env,
  PANEL_DEV_NO_ACCESS: '1',
  PANEL_LISTEN: process.env.PANEL_LISTEN ?? '127.0.0.1:4195',
}
const api = Bun.spawn(['bun', '--watch', 'server/index.ts'], {
  env,
  stdio: ['inherit', 'inherit', 'inherit'],
})
const web = Bun.spawn(['bun', 'x', 'vite'], {
  env,
  stdio: ['inherit', 'inherit', 'inherit'],
})
const stop = () => {
  api.kill()
  web.kill()
  process.exit(0)
}
process.on('SIGINT', stop)
process.on('SIGTERM', stop)
await Promise.race([api.exited, web.exited])
stop()
