// Tests for the worker MCP HTTP server (Spec §4.6.3, M3-1 & M3-2): JSON-RPC 2.0 handling over
// the shared tool table and resources, graceful stop(), EADDRINUSE -> port_conflict with
// { port, pid, command, hint }, macOS/Linux lsof and Windows netstat/tasklist parsing, and a
// static guard ensuring no kill/taskkill calls exist.
import { readFileSync } from 'node:fs'
import { createServer, request as httpRequest, type Server } from 'node:http'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { assert, test } from 'orca/testing'
import {
  createMcpServer,
  parseLsofOutput,
  parseWindowsNetstatOutput,
  parseWindowsTasklistOutput
} from './mcp-server.ts'

const srcDir = dirname(fileURLToPath(import.meta.url))

function postMcp(port: number, body: string, path = '/mcp', method = 'POST'): Promise<{ statusCode: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        hostname: '127.0.0.1',
        port,
        path,
        method,
        headers: { 'Content-Type': 'application/json' },
        timeout: 5000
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
    req.on('error', reject)
    req.write(body)
    req.end()
  })
}

function occupyEphemeralPort(): Promise<{ server: Server; port: number }> {
  return new Promise((resolve, reject) => {
    const decoy = createServer((_req, res) => {
      res.statusCode = 200
      res.end('occupied')
    })
    decoy.once('error', reject)
    decoy.listen(0, '127.0.0.1', () => {
      const address = decoy.address()
      if (!address || typeof address !== 'object') {
        reject(new Error('decoy did not bind a TCP port'))
        return
      }
      resolve({ server: decoy, port: address.port })
    })
  })
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve) => {
    server.closeAllConnections?.()
    server.close(() => resolve())
  })
}

test('serves initialize, ping, tools/list, notifications, parse error and unknown method on POST /mcp', async () => {
  const mcp = createMcpServer({ port: 0, name: 'video-studio', version: '0.1.0' })
  const started = await mcp.start()
  assert.equal(started.state, 'listening')
  if (started.state !== 'listening') return

  try {
    const init = await postMcp(
      started.port,
      JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-06-18', clientInfo: { name: 'test', version: '0' } }
      })
    )
    assert.equal(init.statusCode, 200)
    assert.deepEqual(JSON.parse(init.body), {
      jsonrpc: '2.0',
      id: 1,
      result: {
        protocolVersion: '2025-06-18',
        capabilities: { tools: {}, resources: {} },
        serverInfo: { name: 'video-studio', version: '0.1.0' }
      }
    })

    const ping = await postMcp(started.port, JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'ping' }))
    assert.equal(ping.statusCode, 200)
    assert.deepEqual(JSON.parse(ping.body), { jsonrpc: '2.0', id: 2, result: {} })

    const tools = await postMcp(started.port, JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/list' }))
    assert.equal(tools.statusCode, 200)
    const toolsPayload = JSON.parse(tools.body) as {
      jsonrpc: string
      id: number
      result: { tools: Array<{ name: string; inputSchema: { type: string }; annotations: unknown }> }
    }
    assert.equal(toolsPayload.id, 3)
    assert.equal(toolsPayload.result.tools.length, 20)
    assert.equal(toolsPayload.result.tools[0].name, 'video.episode.list')
    for (const tool of toolsPayload.result.tools) {
      assert.equal(tool.inputSchema.type, 'object')
      assert.ok(tool.annotations !== undefined && tool.annotations !== null, `annotations on ${tool.name}`)
    }

    const notification = await postMcp(started.port, JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }))
    assert.equal(notification.statusCode, 204)
    assert.equal(notification.body, '')

    const parseError = await postMcp(started.port, '{bad json')
    assert.equal(parseError.statusCode, 200)
    assert.equal(JSON.parse(parseError.body).error.code, -32700)

    const unknown = await postMcp(started.port, JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'video.missing' }))
    assert.equal(unknown.statusCode, 200)
    assert.equal(JSON.parse(unknown.body).error.code, -32601)

    const wrongPath = await postMcp(started.port, '{}', '/other')
    assert.equal(wrongPath.statusCode, 404)

    const wrongMethod = await postMcp(started.port, '{}', '/mcp', 'GET')
    assert.equal(wrongMethod.statusCode, 405)
  } finally {
    await mcp.stop()
  }

  assert.equal(mcp.status().state, 'stopped')
})

test('serves tools/call, resources/list, resources/templates/list and resources/read on POST /mcp', async () => {
  const mcp = createMcpServer({ port: 0, name: 'video-studio', version: '0.1.0' })
  const started = await mcp.start()
  assert.equal(started.state, 'listening')
  if (started.state !== 'listening') return

  try {
    const queueCall = await postMcp(
      started.port,
      JSON.stringify({
        jsonrpc: '2.0',
        id: 10,
        method: 'tools/call',
        params: { name: 'video.queue.status', arguments: {} }
      })
    )
    assert.equal(queueCall.statusCode, 200)
    const queuePayload = JSON.parse(queueCall.body) as {
      result: { isError: boolean; content: Array<{ type: string; text: string }> }
    }
    assert.equal(queuePayload.result.isError, false)
    const parsedQueue = JSON.parse(queuePayload.result.content[0].text) as { reading?: unknown }
    assert.ok(parsedQueue.reading !== undefined && parsedQueue.reading !== null, 'reading present')

    const unknownTool = await postMcp(
      started.port,
      JSON.stringify({
        jsonrpc: '2.0',
        id: 11,
        method: 'tools/call',
        params: { name: 'video.nope.nope', arguments: {} }
      })
    )
    assert.equal(unknownTool.statusCode, 200)
    assert.equal(JSON.parse(unknownTool.body).error.code, -32602)

    const resources = await postMcp(started.port, JSON.stringify({ jsonrpc: '2.0', id: 12, method: 'resources/list' }))
    assert.equal(resources.statusCode, 200)
    const resourcesPayload = JSON.parse(resources.body) as {
      result: { resources: Array<{ uri: string }> }
    }
    assert.equal(resourcesPayload.result.resources.length, 5)
    assert.ok(
      resourcesPayload.result.resources.some((item) => item.uri === 'video://guide/workflow'),
      'resources/list includes video://guide/workflow'
    )

    const templates = await postMcp(
      started.port,
      JSON.stringify({ jsonrpc: '2.0', id: 13, method: 'resources/templates/list' })
    )
    assert.equal(templates.statusCode, 200)
    const templatesPayload = JSON.parse(templates.body) as {
      result: { resourceTemplates: Array<{ uriTemplate: string }> }
    }
    assert.equal(templatesPayload.result.resourceTemplates.length, 4)
    for (const tpl of templatesPayload.result.resourceTemplates) {
      assert.match(tpl.uriTemplate, /\{slug\}/)
    }

    const guide = await postMcp(
      started.port,
      JSON.stringify({
        jsonrpc: '2.0',
        id: 14,
        method: 'resources/read',
        params: { uri: 'video://guide/workflow' }
      })
    )
    assert.equal(guide.statusCode, 200)
    const guidePayload = JSON.parse(guide.body) as {
      result: { contents: Array<{ uri: string; mimeType: string; text: string }> }
    }
    assert.equal(guidePayload.result.contents[0].mimeType, 'text/markdown')
    assert.match(guidePayload.result.contents[0].text, /这是网，不是沙箱/)

    const unknownResource = await postMcp(
      started.port,
      JSON.stringify({
        jsonrpc: '2.0',
        id: 15,
        method: 'resources/read',
        params: { uri: 'video://unknown/thing' }
      })
    )
    assert.equal(unknownResource.statusCode, 200)
    assert.equal(JSON.parse(unknownResource.body).error.code, -32602)
  } finally {
    await mcp.stop()
  }
})

test('stop() releases the bound port so another server can listen on it', async () => {
  const first = createMcpServer({ port: 0 })
  const started = await first.start()
  assert.equal(started.state, 'listening')
  if (started.state !== 'listening') return

  await first.stop()

  const second = createMcpServer({ port: started.port })
  const restarted = await second.start()
  assert.equal(restarted.state, 'listening')
  await second.stop()
})

test('reports structured port_conflict with { port, pid, command, hint } on EADDRINUSE without switching ports', async () => {
  const decoy = await occupyEphemeralPort()
  const mcp = createMcpServer({
    port: decoy.port,
    probeOccupant: (targetPort) => ({ pid: 4242, command: `fake-holder:${targetPort}` })
  })

  try {
    const result = await mcp.start()
    assert.equal(result.state, 'conflict')
    if (result.state !== 'conflict') return

    assert.equal(result.error.code, 'port_conflict')
    assert.equal(result.error.port, decoy.port)
    assert.equal(result.error.pid, 4242)
    assert.equal(result.error.command, `fake-holder:${decoy.port}`)
    assert.match(result.error.hint, new RegExp(String(decoy.port)))
    assert.match(result.error.hint, /4242/)
  } finally {
    await mcp.stop()
    await closeServer(decoy.server)
  }
})

test('parses macOS/Linux lsof listener output into PID and command', () => {
  const sample = [
    'COMMAND     PID  USER   FD   TYPE             DEVICE SIZE/OFF NODE NAME',
    'Orca\\x20H 35402 apple   18u  IPv4 0x1234567890abcdef      0t0  TCP 127.0.0.1:4739 (LISTEN)'
  ].join('\n')
  assert.deepEqual(parseLsofOutput(sample), { pid: 35402, command: 'Orca H' })
  assert.deepEqual(parseLsofOutput(''), { pid: null, command: null })
})

test('parses Windows netstat and tasklist output into PID and process name', () => {
  const netstat = [
    'Active Connections',
    '  Proto  Local Address          Foreign Address        State           PID',
    '  TCP    127.0.0.1:4739         0.0.0.0:0              LISTENING       19876',
    '  TCP    127.0.0.1:8080         0.0.0.0:0              LISTENING       5555'
  ].join('\r\n')
  assert.equal(parseWindowsNetstatOutput(netstat, 4739), 19876)
  assert.equal(parseWindowsNetstatOutput(netstat, 9999), null)

  assert.equal(parseWindowsTasklistOutput('"node.exe","19876","Console","1","28,120 K"'), 'node.exe')
  const tableTasklist = [
    'Image Name                     PID Session Name        Session#    Mem Usage',
    '========================= ======== ================ =========== ============',
    'python.exe                   19876 Console                    1     25,000 K'
  ].join('\r\n')
  assert.equal(parseWindowsTasklistOutput(tableTasklist), 'python.exe')
  assert.equal(parseWindowsTasklistOutput('INFO: No tasks are running which match the specified criteria.'), null)
})

test('contains no kill, process.kill, or taskkill calls in MCP server, entry, or worker source', () => {
  for (const file of ['mcp-server.ts', 'mcp-entry.mjs', 'worker.ts']) {
    const text = readFileSync(join(srcDir, file), 'utf8')
    // The test kit's assert has no doesNotMatch, so each refusal is spelled as its own positive.
    assert.ok(!/\bprocess\.kill\s*\(/.test(text), `no process.kill in ${file}`)
    assert.ok(!/\btaskkill\b/i.test(text), `no taskkill in ${file}`)
    assert.ok(!/\bkill\s*\(/.test(text), `no kill() call in ${file}`)
  }
})
