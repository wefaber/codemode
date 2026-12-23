/**
 * Admin of the gateway's catalog and tokens. Runs on the host that holds the database.
 *
 *   bun src/cli.ts catalog publish <spec.json> --url <https://product> [--accept-major]
 *   bun src/cli.ts catalog list
 *   bun src/cli.ts token create --label <name> --scopes a:read,b:write [--days 90]
 *         [--calls-per-minute N] [--bytes-per-day N] [--ingress public|tailnet]
 *   bun src/cli.ts token import --label <name> --scopes a:read   (token on stdin)
 *   bun src/cli.ts token provision --label <name> --scopes a:read --ingress public|tailnet
 *         [--product <name>] [--days 90] [--calls-per-minute N] [--bytes-per-day N]
 *         [--token-file <path>] [--env-out <path>] [--env-var <NAME>]   (token on stdin or in the file)
 *   bun src/cli.ts token check <token|hash|hash-prefix|label> [--ingress public|tailnet]
 *   bun src/cli.ts token limits <hash-prefix> [--calls-per-minute N|none] [--bytes-per-day N|none]
 *         [--ingress public|tailnet|none]
 *   bun src/cli.ts token list
 *   bun src/cli.ts token revoke <hash-prefix>
 *   bun src/cli.ts token admin-create --label <name> [--days 365]   (for the panel process, D6)
 *   bun src/cli.ts catalog export [--out <manifest.json>]   (portable manifest: catalog + token hashes, #18)
 *   bun src/cli.ts catalog restore --from-manifest <manifest.json> [--accept-major]
 *   bun src/cli.ts token restore --from-manifest <manifest.json>
 *   bun src/cli.ts db backup --out <copy.sqlite>   (consistent VACUUM INTO copy, never a hot file copy)
 *
 * `provision` is the gateway half of an agent-token pair (#32): create the token in the PRODUCT first (its
 * `api_tokens` row, with the ingress the product will require), then provision the same plain token here.
 * It imports-or-refreshes the gateway row, records the expected ingress, and optionally writes the secret
 * to an env file (mode 600). It never prints the token.
 */
import { runCli } from './commands.ts'

export * from './manifest.ts'

// Guarded so tests can import the manifest helpers without running the CLI.
if (import.meta.main) {
  runCli(process.argv.slice(2)).catch((err) => {
    console.error(`gateway: ${(err as Error).message}`)
    process.exit(1)
  })
}
