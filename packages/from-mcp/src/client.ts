/**
 * The part of an MCP client that wrapping needs: handshake, `tools/list` and `tools/call`, over stdio or
 * Streamable HTTP. No OAuth: an HTTP server authenticates with the configured headers.
 */

export type McpTool = {
  name: string
  description?: string
  inputSchema?: Record<string, unknown>
  outputSchema?: Record<string, unknown>
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean }
}

export type ServerConfig =
  | {
      command: string
      args?: string[]
      env?: Record<string, string>
      cwd?: string
    }
  | { url: string; headers?: Record<string, string> }

export type McpClient = {
  listTools(): Promise<McpTool[]>
  callTool(name: string, args: unknown): Promise<unknown>
  close(): void
}

type Reply = {
  id?: unknown
  method?: unknown
  result?: unknown
  error?: { message?: string }
}

/** Sends one message; resolves with the reply to requests and with `undefined` to notifications. */
type Transport = {
  send(message: Record<string, unknown>): Promise<Reply | undefined>
  close(): void
}

const PROTOCOL = '2025-06-18'
export const REQUEST_TIMEOUT_MS = 60_000

async function* lines(stream: ReadableStream<Uint8Array>) {
  const decoder = new TextDecoder()
  let buffer = ''
  for await (const chunk of stream) {
    buffer += decoder.decode(chunk, { stream: true })
    let at = buffer.indexOf('\n')
    while (at >= 0) {
      yield buffer.slice(0, at).replace(/\r$/, '')
      buffer = buffer.slice(at + 1)
      at = buffer.indexOf('\n')
    }
  }
  if (buffer) yield buffer
}

function parse(text: string): Reply | undefined {
  try {
    return JSON.parse(text) as Reply
  } catch {
    return undefined
  }
}

function stdioTransport(
  config: Extract<ServerConfig, { command: string }>,
): Transport {
  const proc = Bun.spawn(
    [Bun.which(config.command) ?? config.command, ...(config.args ?? [])],
    {
      cwd: config.cwd,
      env: { ...process.env, ...config.env },
      stdin: 'pipe',
      stdout: 'pipe',
      stderr: 'ignore',
    },
  )
  const pending = new Map<
    unknown,
    { resolve: (r: Reply) => void; reject: (e: Error) => void }
  >()
  let dead = false
  // stderr stays out of the message: it may carry secrets and this text reaches the model.
  const exited = async () =>
    new Error(
      `MCP server exited with code ${await proc.exited} (\`${config.command}\`: run it by hand to see why)`,
    )
  const write = (message: unknown) => {
    proc.stdin.write(`${JSON.stringify(message)}\n`)
    proc.stdin.flush()
  }

  void (async () => {
    for await (const line of lines(proc.stdout)) {
      const msg = parse(line)
      if (!msg || msg.id === undefined) continue // log noise or a notification
      if (typeof msg.method === 'string') {
        // A request from the server (roots, sampling...): none are offered.
        write({
          jsonrpc: '2.0',
          id: msg.id,
          error: { code: -32601, message: 'Unsupported' },
        })
        continue
      }
      pending.get(msg.id)?.resolve(msg)
    }
    dead = true
    const gone = await exited()
    for (const p of pending.values()) p.reject(gone)
  })()

  return {
    async send(message) {
      if (dead) throw await exited()
      if (message.id === undefined) {
        write(message)
        return undefined
      }
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        return await new Promise<Reply>((resolve, reject) => {
          pending.set(message.id, { resolve, reject })
          timer = setTimeout(
            () => reject(new Error('MCP request timed out')),
            REQUEST_TIMEOUT_MS,
          )
          write(message)
        })
      } finally {
        clearTimeout(timer)
        pending.delete(message.id)
      }
    },
    close() {
      proc.kill()
    },
  }
}

const httpError = (status: number) =>
  new Error(
    `MCP server answered HTTP ${status}${
      status === 401 || status === 403
        ? ' (check `headers`: OAuth is not supported)'
        : ''
    }`,
  )

/** The reply to request `id`, from a JSON body or from an SSE stream, which may stay open. */
async function replyFrom(res: Response, id: unknown): Promise<Reply> {
  if (!res.headers.get('content-type')?.includes('text/event-stream'))
    return (await res.json()) as Reply
  if (res.body)
    for await (const line of lines(res.body)) {
      if (!line.startsWith('data:')) continue
      const msg = parse(line.slice(5))
      if (msg?.id === id && msg?.method === undefined) return msg!
    }
  throw new Error('MCP stream ended without a reply')
}

function httpTransport(
  config: Extract<ServerConfig, { url: string }>,
): Transport {
  let session: string | null = null
  return {
    async send(message) {
      const res = await fetch(config.url, {
        method: 'POST',
        headers: {
          ...config.headers,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          'mcp-protocol-version': PROTOCOL,
          ...(session ? { 'mcp-session-id': session } : {}),
        },
        body: JSON.stringify(message),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      })
      session = res.headers.get('mcp-session-id') ?? session
      if (!res.ok) throw httpError(res.status)
      if (message.id === undefined) {
        await res.body?.cancel()
        return undefined
      }
      return replyFrom(res, message.id)
    },
    close() {},
  }
}

export async function connectMcp(config: ServerConfig): Promise<McpClient> {
  const transport =
    'url' in config ? httpTransport(config) : stdioTransport(config)
  let next = 0
  const request = async (method: string, params: unknown) => {
    const reply = await transport.send({
      jsonrpc: '2.0',
      id: ++next,
      method,
      params,
    })
    if (!reply) throw new Error(`No reply to ${method}`)
    if (reply.error) throw new Error(reply.error.message ?? `${method} failed`)
    return reply.result
  }

  try {
    await request('initialize', {
      protocolVersion: PROTOCOL,
      capabilities: {},
      clientInfo: { name: 'codemode-wrap', version: '0.1.0' },
    })
    await transport.send({
      jsonrpc: '2.0',
      method: 'notifications/initialized',
    })
  } catch (err) {
    transport.close()
    throw err
  }

  return {
    async listTools() {
      const tools: McpTool[] = []
      let cursor: string | undefined
      do {
        const page = (await request(
          'tools/list',
          cursor ? { cursor } : {},
        )) as { tools: McpTool[]; nextCursor?: string }
        tools.push(...page.tools)
        cursor = page.nextCursor
      } while (cursor)
      return tools
    },
    callTool: (name, args) =>
      request('tools/call', { name, arguments: args ?? {} }),
    close: () => transport.close(),
  }
}
