#!/usr/bin/env bun
/**
 * `codemode-wrap <config.json>`: serve over stdio. `--report` prints what wrapping saves (size of the upstream tool
 * list against ours) and exits.
 */
import { toolsFor } from '@wefaber/codemode-mcp'
import { parseConfig } from './config.ts'
import { connectAll, runWrap } from './wrap.ts'

const args = process.argv.slice(2)
const path = args.find((a) => !a.startsWith('--'))
if (!path) {
  console.error('usage: codemode-wrap <config.json> [--report]')
  process.exit(2)
}
const servers = parseConfig(await Bun.file(path).json())

if (args.includes('--report')) {
  const wrapped = await connectAll(servers)
  const direct = JSON.stringify(
    wrapped.ops.map((op) => ({
      name: op.id,
      description: op.summary,
      inputSchema: op.input,
    })),
  ).length
  const ours = JSON.stringify(toolsFor({ product: 'codemode' })).length
  console.log(
    JSON.stringify(
      {
        tools: wrapped.ops.length,
        direct,
        wrapped: ours,
        hidden: wrapped.hidden.map((op) => op.id),
        unannotated: wrapped.unannotated,
        failed: wrapped.failed,
      },
      null,
      2,
    ),
  )
  wrapped.close()
  process.exit(0)
}

await runWrap({
  servers,
  input: process.stdin as unknown as AsyncIterable<Uint8Array>,
  write: (line) => process.stdout.write(`${line}\n`),
})
