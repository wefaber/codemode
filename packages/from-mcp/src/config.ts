/**
 * Reads the server list in the shape clients already use: `mcpServers` (Claude Code, Claude Desktop) or `mcp`
 * (OpenCode). `${VAR}` in any string is taken from the environment, so the file carries no secrets.
 */
import type { Level } from '@wefaber/codemode'
import type { ServerConfig } from './client.ts'

export type ConfiguredServer = ServerConfig & { access?: Level }

type Entry = {
  command?: string | string[]
  args?: string[]
  env?: Record<string, string>
  environment?: Record<string, string>
  cwd?: string
  url?: string
  headers?: Record<string, string>
  enabled?: boolean
  access?: string
}

const expand = (value: string, env: Record<string, string | undefined>) =>
  value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_, name: string) => {
    const found = env[name]
    if (found === undefined)
      throw new Error(`Environment variable ${name} is not set`)
    return found
  })

export function parseConfig(
  raw: unknown,
  env: Record<string, string | undefined> = process.env,
): Record<string, ConfiguredServer> {
  const file = (raw ?? {}) as {
    mcpServers?: Record<string, Entry>
    mcp?: Record<string, Entry>
  }
  const entries = file.mcpServers ?? file.mcp
  if (!entries) throw new Error('The config needs `mcpServers` or `mcp`')

  const map = (values?: Record<string, string>) =>
    values &&
    Object.fromEntries(
      Object.entries(values).map(([k, v]) => [k, expand(v, env)]),
    )

  const out: Record<string, ConfiguredServer> = {}
  for (const [name, entry] of Object.entries(entries)) {
    if (entry.enabled === false) continue
    const access = entry.access ?? 'write'
    if (access !== 'read' && access !== 'write' && access !== 'admin')
      throw new Error(`${name}: access must be read, write or admin`)
    if (entry.url) {
      out[name] = {
        url: expand(entry.url, env),
        headers: map(entry.headers),
        access,
      }
      continue
    }
    const [command, ...args] = [entry.command ?? [], entry.args ?? []].flat()
    if (!command) throw new Error(`${name}: needs \`command\` or \`url\``)
    out[name] = {
      command: expand(command, env),
      args: args.map((a) => expand(a, env)),
      env: map(entry.env ?? entry.environment),
      cwd: entry.cwd,
      access,
    }
  }
  return out
}
