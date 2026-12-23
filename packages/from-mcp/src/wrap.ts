/** The stdio MCP server that stands in front of the configured ones and exposes only `search` and `execute`. */
import { serveRpc } from '@wefaber/codemode-mcp'
import { connectMcp, type McpClient } from './client.ts'
import type { ConfiguredServer } from './config.ts'
import { fromMcp, type Upstream } from './from-mcp.ts'

/** Connects to every server. One that does not answer is reported in `spec.failed`, not fatal. */
export async function connectAll(servers: Record<string, ConfiguredServer>) {
  const clients: McpClient[] = []
  const upstreams: Record<string, Upstream> = {}
  await Promise.all(
    Object.entries(servers).map(async ([name, config]) => {
      let client: McpClient
      try {
        client = await connectMcp(config)
        clients.push(client)
      } catch (err) {
        client = {
          listTools: () => Promise.reject(err),
          callTool: () => Promise.reject(err),
          close() {},
        }
      }
      const { access, unannotated, tools } = config
      upstreams[name] = { client, access, unannotated, tools }
    }),
  )
  const wrapped = await fromMcp(upstreams)
  return { ...wrapped, close: () => clients.forEach((c) => c.close()) }
}

export async function runWrap(opts: {
  servers: Record<string, ConfiguredServer>
  input: AsyncIterable<Uint8Array | string> | Iterable<Uint8Array | string>
  write: (line: string) => void
}) {
  const names = Object.keys(opts.servers).join(', ')
  const info = {
    product: 'codemode',
    instructions: `Tools of these MCP servers through Code Mode: ${names}. Find operations with \`search\`, then call them from \`execute\` as \`codemode.<server>.<tool>(args)\`.`,
    descriptions: {
      search:
        'Runs JavaScript over `spec` ({ ops: [{ id: "server.tool", scope, summary, input, output }], hidden: [{ id, scope, access }] (above the access of its server), failed }) and returns what the code returns. Filter `spec.ops` and return only what you need.',
      execute:
        'Runs JavaScript with `codemode.<server>.<tool>(args)` (async). Chain several calls in one run and return only what matters.',
    },
  }
  // Connecting starts now but does not delay `initialize`: clients give a server only seconds to answer it.
  const ready = connectAll(opts.servers)
  try {
    await serveRpc({
      input: opts.input,
      write: opts.write,
      info,
      runTool: async (kind, code) => (await ready).run(kind, code),
    })
  } finally {
    ;(await ready).close()
  }
}
