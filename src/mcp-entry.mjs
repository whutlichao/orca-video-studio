// The plugin's MCP entry: Orca lists it under Settings -> MCP servers (From plugins) and starts
// it as `node src/mcp-entry.mjs`, speaking JSON-RPC 2.0 over stdio, one message per line.
// Normal mode: probes POST to the worker's 127.0.0.1:4739 /mcp endpoint (overridable via
// ORCA_VIDEO_STUDIO_MCP_URL or ORCA_VIDEO_STUDIO_MCP_PORT) and forwards stdio <-> HTTP when
// reachable.
// Fallback mode (c): if unreachable, serves the same tool table and resources from
// `src/mcp-tools.ts` in-process and explains on stderr that it is running in degraded mode.
import { readFileSync } from 'node:fs'
import http from 'node:http'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import {
  callTool,
  listResources,
  listTools,
  mcpResourceContents,
  mcpToolCallResult,
  memoryToolStorage,
  MCP_RESOURCE_TEMPLATES,
  readResource
} from './mcp-tools.ts'

// Name and version come from the manifest, so the server cannot drift from the plugin it ships
// in. This file's own URL, not the working directory, decides where the manifest is.
const manifest = JSON.parse(readFileSync(new URL('../orca-plugin.json', import.meta.url), 'utf8'))

const DEFAULT_PROTOCOL = 'http:'
const DEFAULT_HOST = '127.0.0.1'
const DEFAULT_PORT = 4739
const DEFAULT_PATH = '/mcp'
const PARSE_ERROR = -32700
const METHOD_NOT_FOUND = -32601
const INVALID_PARAMS = -32602
const INTERNAL_ERROR = -32603
/** What the server answers when the client names no protocol version. */
const FALLBACK_PROTOCOL_VERSION = '2025-06-18'
const DEGRADED_MESSAGE = '运行在降级模式：MCP 由外部入口提供，worker 只做 UI 桥'
const PROBE_TIMEOUT_MS = 1000
const FORWARD_TIMEOUT_MS = 10000

const context = {
  storage: memoryToolStorage(),
  root: process.env.ORCA_VIDEO_STUDIO_ROOT ?? null,
  pluginDir: fileURLToPath(new URL('..', import.meta.url)),
  queue: null
}

function argsObject(value) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {}
  return value
}

function resolveTargetUrl() {
  const explicit = process.env.ORCA_VIDEO_STUDIO_MCP_URL
  if (typeof explicit === 'string' && explicit.trim()) return new URL(explicit.trim())
  const rawPort = process.env.ORCA_VIDEO_STUDIO_MCP_PORT
  const parsedPort = rawPort ? Number.parseInt(rawPort, 10) : NaN
  const port = Number.isInteger(parsedPort) && parsedPort > 0 && parsedPort <= 65535 ? parsedPort : DEFAULT_PORT
  const url = new URL(`${DEFAULT_PROTOCOL}//${DEFAULT_HOST}:${port}`)
  url.pathname = DEFAULT_PATH
  return url
}

const targetUrl = resolveTargetUrl()

function reply(message) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`)
}

function fail(id, code, message) {
  process.stderr.write(`mcp-entry: ${message}\n`)
  reply({ id, error: { code, message } })
}

function postJson(url, body, timeoutMs) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: url.hostname,
        port: Number(url.port) || 80,
        path: `${url.pathname}${url.search}`,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body, 'utf8')
        },
        timeout: timeoutMs
      },
      (res) => {
        let data = ''
        res.setEncoding('utf8')
        res.on('data', (chunk) => {
          data += chunk
        })
        res.on('end', () => resolve({ statusCode: res.statusCode ?? 0, body: data }))
        res.on('error', reject)
      }
    )
    req.on('timeout', () => {
      req.destroy(new Error(`timeout after ${timeoutMs}ms`))
    })
    req.on('error', reject)
    req.write(body)
    req.end()
  })
}

let mode = null
let degradedNoticeWritten = false

function announceFallback() {
  if (degradedNoticeWritten) return
  degradedNoticeWritten = true
  process.stderr.write(`${DEGRADED_MESSAGE}\n`)
}

async function detectMode() {
  if (mode !== null) return mode
  try {
    const probe = await postJson(
      targetUrl,
      JSON.stringify({ jsonrpc: '2.0', id: '__probe__', method: 'ping' }),
      PROBE_TIMEOUT_MS
    )
    if (probe.statusCode >= 200 && probe.statusCode < 300) {
      mode = 'forward'
      return mode
    }
  } catch {
    // Worker listener unreachable: fall through to degraded mode (c).
  }
  mode = 'fallback'
  announceFallback()
  return mode
}

async function handleFallback(message) {
  // Notifications carry no id and are answered with nothing.
  if (message.id === undefined) return

  switch (message.method) {
    case 'initialize': {
      const requested = message.params?.protocolVersion
      reply({
        id: message.id,
        result: {
          protocolVersion: typeof requested === 'string' ? requested : FALLBACK_PROTOCOL_VERSION,
          capabilities: { tools: {}, resources: {} },
          serverInfo: { name: manifest.id, version: manifest.version }
        }
      })
      return
    }
    case 'ping':
      reply({ id: message.id, result: {} })
      return
    case 'tools/list':
      reply({ id: message.id, result: { tools: listTools() } })
      return
    case 'tools/call': {
      if (typeof message.params?.name !== 'string') {
        fail(message.id, INVALID_PARAMS, 'tools/call needs a tool name.')
        return
      }
      const answer = await callTool(message.params.name, argsObject(message.params?.arguments), context)
      if (answer.ok === false && answer.error.code === 'tool-unknown') {
        fail(message.id, INVALID_PARAMS, answer.error.message)
        return
      }
      reply({ id: message.id, result: mcpToolCallResult(answer) })
      return
    }
    case 'resources/list':
      reply({ id: message.id, result: { resources: listResources() } })
      return
    case 'resources/templates/list':
      reply({ id: message.id, result: { resourceTemplates: MCP_RESOURCE_TEMPLATES } })
      return
    case 'resources/read': {
      if (typeof message.params?.uri !== 'string') {
        fail(message.id, INVALID_PARAMS, 'resources/read needs a resource uri.')
        return
      }
      const answer = await readResource(message.params.uri, context)
      if (!answer.ok) {
        fail(message.id, INVALID_PARAMS, answer.error.message)
        return
      }
      reply({ id: message.id, result: mcpResourceContents(answer) })
      return
    }
    default:
      fail(message.id, METHOD_NOT_FOUND, `Method not found: ${message.method}`)
  }
}

async function handleLine(line) {
  if (!line.trim()) return

  let message
  try {
    message = JSON.parse(line)
  } catch {
    fail(null, PARSE_ERROR, 'Parse error')
    return
  }

  if (typeof message !== 'object' || message === null || Array.isArray(message)) {
    fail(null, PARSE_ERROR, 'Parse error')
    return
  }

  const activeMode = await detectMode()
  if (activeMode === 'forward') {
    try {
      const response = await postJson(targetUrl, JSON.stringify(message), FORWARD_TIMEOUT_MS)
      // Notifications carry no id and receive no reply on stdio.
      if (message.id === undefined) return
      if (response.statusCode === 204) return
      if (response.statusCode >= 200 && response.statusCode < 300 && response.body.trim()) {
        process.stdout.write(`${response.body.trim()}\n`)
        return
      }
      // The worker is up but answered without a message: report that. Answering here would
      // pretend the worker had answered, and would hide its fault behind an in-process result.
      fail(message.id, INTERNAL_ERROR, `worker answered HTTP ${response.statusCode}`)
      return
    } catch {
      // Worker dropped mid-session: degrade to minimal in-process mode (c).
      mode = 'fallback'
      announceFallback()
    }
  }

  await handleFallback(message)
}

let queue = Promise.resolve()
createInterface({ input: process.stdin, crlfDelay: Infinity }).on('line', (line) => {
  queue = queue.then(() => handleLine(line))
})
