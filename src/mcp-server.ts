// The worker's MCP HTTP server (Spec §4.6.3, D1 conclusion (a)). It listens on 127.0.0.1:4739
// (or an injected host/port in tests) for POST /mcp JSON-RPC 2.0 requests and serves the shared
// tool table and resources from `src/mcp-tools.ts`.
//
// On EADDRINUSE it never switches ports and never terminates the owning process: it probes the
// occupant with platform commands (lsof on macOS/Linux, netstat + tasklist on Windows) and reports
// a structured `port_conflict` error carrying { port, pid, command, hint }.
import { spawnSync } from 'node:child_process'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { fileURLToPath } from 'node:url'
import {
  callTool,
  listResources,
  listTools,
  MCP_RESOURCE_TEMPLATES,
  mcpResourceContents,
  mcpToolCallResult,
  memoryToolStorage,
  readResource,
  TOOL_NAMES,
  type ToolContext
} from './mcp-tools.ts'

export const DEFAULT_MCP_HOST = '127.0.0.1'
export const DEFAULT_MCP_PORT = 4739
export const DEFAULT_MCP_PATH = '/mcp'
export const FALLBACK_PROTOCOL_VERSION = '2025-06-18'

const PARSE_ERROR = -32700
const METHOD_NOT_FOUND = -32601
const INVALID_PARAMS = -32602

export type PortOccupant = {
  pid: number | null
  command: string | null
}

export type OccupantProbe = (port: number) => PortOccupant

export type PortConflictError = {
  code: 'port_conflict'
  message: string
  port: number
  pid: number | null
  command: string | null
  hint: string
}

export type McpServerStatus =
  | { state: 'stopped'; host: string; port: number }
  | { state: 'listening'; host: string; port: number; url: string }
  | { state: 'conflict'; host: string; port: number; error: PortConflictError }
  | { state: 'error'; host: string; port: number; error: { code: string; message: string } }

export type McpServerOptions = {
  host?: string
  port?: number
  name?: string
  version?: string
  platform?: string
  probeOccupant?: OccupantProbe
  /** The tool surface's context: the worker's storage, the projects root, and the tool table. */
  context?: ToolContext
}

export type McpServer = {
  start(): Promise<McpServerStatus>
  stop(): Promise<void>
  status(): McpServerStatus
}

/** Parses `lsof -nP -iTCP:<port> -sTCP:LISTEN` output into the first listener's PID and command. */
export function parseLsofOutput(output: string): PortOccupant {
  const lines = output.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
  for (const line of lines) {
    if (line.startsWith('COMMAND')) continue
    const match = /^(\S+)\s+(\d+)\b/.exec(line)
    if (!match) continue
    const command = match[1].replace(/\\x20/g, ' ')
    const pid = Number.parseInt(match[2], 10)
    return {
      pid: Number.isFinite(pid) ? pid : null,
      command: command || null
    }
  }
  return { pid: null, command: null }
}

/** Parses Windows `netstat -ano` output to find the PID listening on `port`. */
export function parseWindowsNetstatOutput(output: string, port: number): number | null {
  const lines = output.split(/\r?\n/)
  for (const raw of lines) {
    const line = raw.trim()
    if (!line || !/LISTENING/i.test(line)) continue
    // The address column ends in `:<port>`; comparing the text beats building a RegExp from it.
    const localAddress = line.split(/\s+/)[1] ?? ''
    if (!localAddress.endsWith(`:${port}`)) continue
    const match = /(\d+)\s*$/.exec(line)
    if (!match) continue
    const pid = Number.parseInt(match[1], 10)
    if (Number.isFinite(pid)) return pid
  }
  return null
}

/** Parses Windows `tasklist /FI "PID eq <pid>"` output (table or CSV) into the process image name. */
export function parseWindowsTasklistOutput(output: string): string | null {
  const lines = output.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
  for (const line of lines) {
    if (line.startsWith('INFO:')) continue
    if (line.startsWith('Image Name')) continue
    if (line.startsWith('=')) continue
    if (line.startsWith('"')) {
      const csvMatch = /^"([^"]+)"/.exec(line)
      if (csvMatch && csvMatch[1]) return csvMatch[1]
    }
    const tableMatch = /^(\S+)\s+\d+\b/.exec(line)
    if (tableMatch && tableMatch[1]) return tableMatch[1]
  }
  return null
}

/** Probes which process holds `port`, using read-only OS commands and never terminating anything. */
export function probePortOccupant(port: number, osPlatform: string = process.platform): PortOccupant {
  try {
    if (osPlatform === 'win32') {
      const netstat = spawnSync('netstat', ['-ano'], { encoding: 'utf8', timeout: 3000 })
      const pid = parseWindowsNetstatOutput(netstat.stdout || '', port)
      if (pid === null) return { pid: null, command: null }
      const tasklist = spawnSync('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], {
        encoding: 'utf8',
        timeout: 3000
      })
      const command = parseWindowsTasklistOutput(tasklist.stdout || '')
      return { pid, command }
    }
    const lsof = spawnSync('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN'], {
      encoding: 'utf8',
      timeout: 3000
    })
    return parseLsofOutput(lsof.stdout || '')
  } catch {
    return { pid: null, command: null }
  }
}

export function createPortConflictError(port: number, occupant: PortOccupant): PortConflictError {
  // The occupant's own words when it is known, else the pid alone, else the safest thing to say.
  let owner = occupant.command || 'another process'
  if (occupant.pid !== null) owner = `PID ${occupant.pid}${occupant.command ? ` (${occupant.command})` : ''}`
  const hint = `Stop ${owner} manually to free port ${port}, then retry. This plugin never terminates other processes or switches ports silently.`
  return {
    code: 'port_conflict',
    message: `Port ${port} is already in use by ${owner}.`,
    port,
    pid: occupant.pid,
    command: occupant.command,
    hint
  }
}

type RpcParams = {
  protocolVersion?: unknown
  name?: unknown
  arguments?: unknown
  uri?: unknown
}

type JsonRpcMessage = {
  jsonrpc?: unknown
  id?: unknown
  method?: unknown
  params?: RpcParams | unknown
}

function asObject(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {}
  return value as Record<string, unknown>
}

function writeJson(res: ServerResponse, statusCode: number, payload: unknown): void {
  res.writeHead(statusCode, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify(payload))
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let body = ''
    req.setEncoding('utf8')
    req.on('data', (chunk) => {
      body += chunk
    })
    req.on('end', () => resolve(body))
    req.on('error', reject)
  })
}

async function handleRpcMessage(
  message: JsonRpcMessage,
  name: string,
  version: string,
  context: ToolContext
): Promise<unknown | null> {
  // Notifications carry no id and receive no reply.
  if (message.id === undefined) return null
  const id = message.id
  const method = typeof message.method === 'string' ? message.method : ''
  const params = asObject(message.params) as RpcParams

  switch (method) {
    case 'initialize': {
      const requested = params.protocolVersion
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: typeof requested === 'string' ? requested : FALLBACK_PROTOCOL_VERSION,
          capabilities: { tools: {}, resources: {} },
          serverInfo: { name, version }
        }
      }
    }
    case 'ping':
      return { jsonrpc: '2.0', id, result: {} }
    case 'tools/list':
      return { jsonrpc: '2.0', id, result: { tools: listTools() } }
    case 'tools/call': {
      if (typeof params.name !== 'string') {
        return {
          jsonrpc: '2.0',
          id,
          error: {
            code: INVALID_PARAMS,
            message: `tools/call needs a tool name: the ${TOOL_NAMES.length} names are ${TOOL_NAMES.join(', ')}`
          }
        }
      }
      const answer = await callTool(params.name, asObject(params.arguments), context)
      if (answer.ok === false && answer.error.code === 'tool-unknown') {
        return {
          jsonrpc: '2.0',
          id,
          error: { code: INVALID_PARAMS, message: answer.error.message }
        }
      }
      return { jsonrpc: '2.0', id, result: mcpToolCallResult(answer) }
    }
    case 'resources/list':
      return { jsonrpc: '2.0', id, result: { resources: listResources() } }
    case 'resources/templates/list':
      return { jsonrpc: '2.0', id, result: { resourceTemplates: MCP_RESOURCE_TEMPLATES } }
    case 'resources/read': {
      if (typeof params.uri !== 'string') {
        return {
          jsonrpc: '2.0',
          id,
          error: { code: INVALID_PARAMS, message: 'resources/read needs a resource uri.' }
        }
      }
      const answer = await readResource(params.uri, context)
      if (answer.ok === false) {
        return {
          jsonrpc: '2.0',
          id,
          error: { code: INVALID_PARAMS, message: answer.error.message, data: { code: answer.error.code } }
        }
      }
      return { jsonrpc: '2.0', id, result: mcpResourceContents(answer) }
    }
    default:
      return {
        jsonrpc: '2.0',
        id,
        error: { code: METHOD_NOT_FOUND, message: `Method not found: ${method}` }
      }
  }
}

export function createMcpServer(options: McpServerOptions = {}): McpServer {
  const host = options.host ?? DEFAULT_MCP_HOST
  const port = options.port ?? DEFAULT_MCP_PORT
  const name = options.name ?? 'video-studio'
  const version = options.version ?? '0.1.0'
  const probeOccupant = options.probeOccupant ?? ((targetPort: number) => probePortOccupant(targetPort, options.platform))
  const context: ToolContext = options.context ?? {
    storage: memoryToolStorage(),
    root: process.env.ORCA_VIDEO_STUDIO_ROOT ?? null,
    pluginDir: fileURLToPath(new URL('..', import.meta.url)),
    queue: null
  }

  let server: Server | null = null
  let starting: Promise<McpServerStatus> | null = null
  let currentStatus: McpServerStatus = { state: 'stopped', host, port }

  async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const pathname = (req.url ?? '/').split('?')[0]
    if (pathname !== DEFAULT_MCP_PATH) {
      writeJson(res, 404, { error: 'Not Found' })
      return
    }
    if (req.method !== 'POST') {
      writeJson(res, 405, { error: 'Method Not Allowed' })
      return
    }

    let raw: string
    try {
      raw = await readBody(req)
    } catch {
      writeJson(res, 200, {
        jsonrpc: '2.0',
        id: null,
        error: { code: PARSE_ERROR, message: 'Parse error' }
      })
      return
    }

    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      writeJson(res, 200, {
        jsonrpc: '2.0',
        id: null,
        error: { code: PARSE_ERROR, message: 'Parse error' }
      })
      return
    }

    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      writeJson(res, 200, {
        jsonrpc: '2.0',
        id: null,
        error: { code: PARSE_ERROR, message: 'Parse error' }
      })
      return
    }

    const answer = await handleRpcMessage(parsed as JsonRpcMessage, name, version, context)
    if (answer === null) {
      res.statusCode = 204
      res.end()
      return
    }
    writeJson(res, 200, answer)
  }

  return {
    status(): McpServerStatus {
      return currentStatus
    },

    async start(): Promise<McpServerStatus> {
      if (currentStatus.state === 'listening') return currentStatus
      if (starting !== null) return starting

      const nextServer = createServer((req, res) => {
        void handleRequest(req, res)
      })
      // Orca's own channel is what keeps this worker alive; the port is a service it offers, not
      // work in flight, so a worker whose other work has drained must still be able to exit.
      nextServer.unref?.()

      starting = new Promise<McpServerStatus>((resolve) => {
        const onError = (error: { code?: string; message?: string }) => {
          server = null
          if (error.code === 'EADDRINUSE') {
            const conflict = createPortConflictError(port, probeOccupant(port))
            currentStatus = { state: 'conflict', host, port, error: conflict }
            resolve(currentStatus)
            return
          }
          currentStatus = {
            state: 'error',
            host,
            port,
            error: { code: error.code ?? 'listen_error', message: error.message ?? String(error) }
          }
          resolve(currentStatus)
        }

        nextServer.once('error', onError)
        nextServer.listen(port, host, () => {
          nextServer.removeListener('error', onError)
          server = nextServer
          const address = nextServer.address()
          const boundPort = address && typeof address === 'object' ? address.port : port
          currentStatus = {
            state: 'listening',
            host,
            port: boundPort,
            url: `http://${host}:${boundPort}${DEFAULT_MCP_PATH}`
          }
          resolve(currentStatus)
        })
      })

      const settled = await starting
      // A conflict or a listen error left nothing bound, so the next start() may try the port again.
      if (settled.state !== 'listening') starting = null
      return settled
    },

    async stop(): Promise<void> {
      // A stop can arrive before start()'s listen lands: a worker saved and reloaded in the same
      // tick would otherwise leave a listening server no one holds, and 4739 held by a ghost.
      const inFlight = starting
      starting = null
      if (inFlight !== null) await inFlight.catch(() => undefined)

      const active = server
      server = null
      currentStatus = { state: 'stopped', host, port }
      if (!active) return
      await new Promise<void>((resolve) => {
        active.closeAllConnections?.()
        active.close(() => resolve())
      })
    }
  }
}
