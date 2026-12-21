// The plugin's MCP entry: Orca lists it under Settings -> MCP servers (From plugins) and starts
// it as `node src/mcp-entry.mjs`, speaking JSON-RPC 2.0 over stdio, one message per line. At M0
// it is a skeleton: it answers the handshake and offers no tools or resources. The tool table,
// resources and the 4739 listener arrive with M3.
import { readFileSync } from 'node:fs'
import { createInterface } from 'node:readline'

// Name and version come from the manifest, so the server cannot drift from the plugin it ships
// in. This file's own URL, not the working directory, decides where the manifest is.
const manifest = JSON.parse(readFileSync(new URL('../orca-plugin.json', import.meta.url), 'utf8'))

const PARSE_ERROR = -32700
const METHOD_NOT_FOUND = -32601
/** What the server answers when the client names no protocol version. */
const FALLBACK_PROTOCOL_VERSION = '2025-06-18'

function reply(message) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`)
}

function fail(id, code, message) {
  process.stderr.write(`mcp-entry: ${message}\n`)
  reply({ id, error: { code, message } })
}

createInterface({ input: process.stdin, crlfDelay: Infinity }).on('line', (line) => {
  if (!line.trim()) return

  let message
  try {
    message = JSON.parse(line)
  } catch {
    fail(null, PARSE_ERROR, 'Parse error')
    return
  }
  // Notifications carry no id and are answered with nothing.
  if (message.id === undefined) return

  switch (message.method) {
    case 'initialize': {
      const requested = message.params?.protocolVersion
      reply({
        id: message.id,
        result: {
          protocolVersion: typeof requested === 'string' ? requested : FALLBACK_PROTOCOL_VERSION,
          capabilities: { tools: {} },
          serverInfo: { name: manifest.id, version: manifest.version }
        }
      })
      return
    }
    case 'ping':
      reply({ id: message.id, result: {} })
      return
    case 'tools/list':
      reply({ id: message.id, result: { tools: [] } })
      return
    default:
      fail(message.id, METHOD_NOT_FOUND, `Method not found: ${message.method}`)
  }
})
