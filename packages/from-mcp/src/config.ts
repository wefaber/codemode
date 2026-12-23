/**
 * Reads the server list in the shape clients already use: `mcpServers` (Claude Code, Claude Desktop) or `mcp`
 * (OpenCode). `${VAR}` in any string is taken from the environment, so the file carries no secrets.
 */
import type { Level } from '@wefaber/codemode'
import type { ServerConfig } from './client.ts'

export type ConfiguredServer = ServerConfig & {
  access?: Level
  /** Level of the tools that declare no annotations. `write` by default. */
  unannotated?: Level
  /** Level of single tools, by their upstream name. Wins over annotations. */
  tools?: Record<string, Level>
}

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
  unannotated?: string
  tools?: Record<string, string>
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

const levelFrom = (field: string, value: string): Level => {
  if (value !== 'read' && value !== 'write' && value !== 'admin')
    throw new Error(`${field} must be read, write or admin`)
  return value
}

const levelsOf = (name: string, entry: Entry) => ({
  access: levelFrom(`${name}: access`, entry.access ?? 'write'),
  unannotated:
    entry.unannotated === undefined
      ? undefined
      : levelFrom(`${name}: unannotated`, entry.unannotated),
  tools:
    entry.tools &&
    Object.fromEntries(
      Object.entries(entry.tools).map(([tool, level]) => [
        tool,
        levelFrom(`${name}: tools.${tool}`, level),
      ]),
    ),
})

const entryOf = (
  name: string,
  entry: Entry,
  env: Env,
): ConfiguredServer | null => {
  if (entry.enabled === false) return null
  const levels = levelsOf(name, entry)
  if (entry.url)
    return {
      url: expand(entry.url, env),
      headers: mapValues(entry.headers, env),
      ...levels,
    }
  const [command, ...args] = [entry.command ?? [], entry.args ?? []].flat()
  if (!command) throw new Error(`${name}: needs \`command\` or \`url\``)
  return {
    command: expand(command, env),
    args: args.map((arg) => expand(arg, env)),
    env: mapValues(entry.env ?? entry.environment, env),
    cwd: entry.cwd,
    ...levels,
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
