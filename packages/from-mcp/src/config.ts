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

type Env = Record<string, string | undefined>

const expand = (value: string, env: Env) =>
  value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_, name: string) => {
    const found = env[name]
    if (found === undefined)
      throw new Error(`Environment variable ${name} is not set`)
    return found
  })

const mapValues = (
  values: Record<string, string> | undefined,
  env: Env,
): Record<string, string> | undefined =>
  values &&
  Object.fromEntries(
    Object.entries(values).map(([key, value]) => [key, expand(value, env)]),
  )

const accessOf = (name: string, entry: Entry): Level => {
  const access = entry.access ?? 'write'
  if (access !== 'read' && access !== 'write' && access !== 'admin')
    throw new Error(`${name}: access must be read, write or admin`)
  return access
}

const entryOf = (
  name: string,
  entry: Entry,
  env: Env,
): ConfiguredServer | null => {
  if (entry.enabled === false) return null
  const access = accessOf(name, entry)
  if (entry.url)
    return {
      url: expand(entry.url, env),
      headers: mapValues(entry.headers, env),
      access,
    }
  const [command, ...args] = [entry.command ?? [], entry.args ?? []].flat()
  if (!command) throw new Error(`${name}: needs \`command\` or \`url\``)
  return {
    command: expand(command, env),
    args: args.map((arg) => expand(arg, env)),
    env: mapValues(entry.env ?? entry.environment, env),
    cwd: entry.cwd,
    access,
  }
}

export function parseConfig(
  raw: unknown,
  env: Env = process.env,
): Record<string, ConfiguredServer> {
  const file = (raw ?? {}) as {
    mcpServers?: Record<string, Entry>
    mcp?: Record<string, Entry>
  }
  const entries = file.mcpServers ?? file.mcp
  if (!entries) throw new Error('The config needs `mcpServers` or `mcp`')

  const out: Record<string, ConfiguredServer> = {}
  for (const [name, entry] of Object.entries(entries)) {
    const server = entryOf(name, entry, env)
    if (server) out[name] = server
  }
  return out
}
