import { handleRpc, type RpcRequest, type ToolInfo } from './protocol.ts'

type Input = AsyncIterable<string | Uint8Array> | Iterable<string | Uint8Array>

type RunTool = (
  kind: 'search' | 'execute',
  code: string,
) => Promise<{ body: unknown; isError: boolean }>

export type ServeRpcOptions = {
  input: Input
  write: (line: string) => void
  info: ToolInfo
  runTool: RunTool
}

/** Reads newline-delimited JSON-RPC from `input` and answers on `write`. Resolves when `input` ends. */
export async function serveRpc(opts: ServeRpcOptions): Promise<void> {
  const decoder = new TextDecoder()
  let buffer = ''
  const handleLine = async (line: string) => {
    if (line.trim() === '') return
    let message: RpcRequest
    try {
      message = JSON.parse(line) as RpcRequest
    } catch {
      opts.write(
        JSON.stringify({
          jsonrpc: '2.0',
          id: null,
          error: { code: -32700, message: 'Invalid JSON' },
        }),
      )
      return
    }
    const reply = await handleRpc(message, opts.info, opts.runTool)
    if (reply) opts.write(JSON.stringify(reply))
  }

  for await (const chunk of opts.input) {
    buffer +=
      typeof chunk === 'string'
        ? chunk
        : decoder.decode(chunk, { stream: true })
    let at = buffer.indexOf('\n')
    while (at >= 0) {
      await handleLine(buffer.slice(0, at))
      buffer = buffer.slice(at + 1)
      at = buffer.indexOf('\n')
    }
  }
  await handleLine(buffer)
}
