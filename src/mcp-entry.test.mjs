// Tests for the MCP stdio entry: forwards stdio <-> HTTP when the worker listener responds,
// and falls back to degraded mode (c) serving the shared tool table and resources in-process
// with a clear stderr message when unreachable.
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const entry = fileURLToPath(new URL('./mcp-entry.mjs', import.meta.url))

/** Starts the entry, writes every message, ends stdin, and returns parsed replies + stderr. */
function converse(messages, env = {}, timeoutMs = 10_000) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [entry], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, ...env }
    })
    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      reject(new Error(`mcp-entry did not exit in ${timeoutMs}ms; stderr: ${stderr}`))
    }, timeoutMs)

    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk) => (stdout += chunk))
    child.stderr.on('data', (chunk) => (stderr += chunk))
    child.on('error', reject)
    child.on('close', (code) => {
      clearTimeout(timer)
      try {
        assert.equal(code, 0, stderr)
        const lines = stdout.split('\n').filter((line) => line.trim())
        resolve({ replies: lines.map((line) => JSON.parse(line)), stderr })
      } catch (error) {
        reject(error)
      }
    })

    for (const message of messages) {
      child.stdin.write(typeof message === 'string' ? `${message}\n` : `${JSON.stringify(message)}\n`)
    }
    child.stdin.end()
  })
}

function startStubWorker() {
  const seenMethods = []
  const server = createServer((req, res) => {
    if (req.url !== '/mcp' || req.method !== 'POST') {
      res.writeHead(404)
      res.end()
      return
    }
    let body = ''
    req.setEncoding('utf8')
    req.on('data', (chunk) => {
      body += chunk
    })
    req.on('end', () => {
      const msg = JSON.parse(body)
      seenMethods.push(msg.method)
      if (msg.id === undefined) {
        res.writeHead(204)
        res.end()
        return
      }
      res.writeHead(200, { 'Content-Type': 'application/json' })
      if (msg.method === 'ping') {
        res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {} }))
        return
      }
      if (msg.method === 'tools/list') {
        res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { tools: [{ name: 'forwarded.marker' }] } }))
        return
      }
      res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'Method not found' } }))
    })
  })
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      resolve({
        port: addr.port,
        seenMethods,
        close: () => new Promise((done) => server.close(() => done()))
      })
    })
  })
}

/** A worker that answers the entry's probe, then fails: up, but not answering with a message. */
function startFailingWorker() {
  const server = createServer((req, res) => {
    let body = ''
    req.setEncoding('utf8')
    req.on('data', (chunk) => {
      body += chunk
    })
    req.on('end', () => {
      const msg = JSON.parse(body)
      if (msg.id === '__probe__') {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {} }))
        return
      }
      res.writeHead(500, { 'Content-Type': 'text/plain' })
      res.end('boom')
    })
  })
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      resolve({ port: addr.port, close: () => new Promise((done) => server.close(() => done())) })
    })
  })
}

test('answers the handshake and offers the 20 shared tools in degraded fallback mode', async () => {
  const { replies, stderr } = await converse(
    [
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-06-18',
          capabilities: {},
          clientInfo: { name: 'skeleton-test', version: '0.0.0' }
        }
      },
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { jsonrpc: '2.0', id: 2, method: 'tools/list' }
    ],
    { ORCA_VIDEO_STUDIO_MCP_PORT: '1' }
  )

  // The notification is answered with nothing, so the id'd requests answer in order.
  assert.equal(replies.length, 2)
  const [initialized, tools] = replies
  assert.equal(initialized.jsonrpc, '2.0')
  assert.equal(initialized.id, 1)
  assert.equal(initialized.result.protocolVersion, '2025-06-18')
  assert.equal(initialized.result.serverInfo.name, 'video-studio')
  assert.match(initialized.result.serverInfo.version, /^\d+\.\d+\.\d+$/)
  assert.deepEqual(initialized.result.capabilities, { tools: {}, resources: {} })
  assert.equal(tools.id, 2)
  assert.equal(tools.result.tools.length, 20)
  assert.equal(tools.result.tools[0].name, 'video.episode.list')
  assert.match(stderr, /运行在降级模式/)
})

test('answers tools/call, resources/list and resources/read in degraded fallback mode', async () => {
  const { replies, stderr } = await converse(
    [
      { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'video.queue.status', arguments: {} } },
      { jsonrpc: '2.0', id: 6, method: 'resources/list' },
      { jsonrpc: '2.0', id: 7, method: 'resources/read', params: { uri: 'video://guide/workflow' } }
    ],
    { ORCA_VIDEO_STUDIO_MCP_PORT: '1' }
  )

  assert.equal(replies.length, 3)
  const [queueCall, resourcesList, guideRead] = replies
  assert.equal(queueCall.id, 5)
  assert.equal(queueCall.result.isError, false)
  assert.equal(JSON.parse(queueCall.result.content[0].text).ok, true)

  assert.equal(resourcesList.id, 6)
  assert.equal(resourcesList.result.resources.length, 5)

  assert.equal(guideRead.id, 7)
  assert.match(guideRead.result.contents[0].text, /这是网，不是沙箱/)
  assert.match(stderr, /运行在降级模式/)
})

test('answers ping, as an MCP client may ask at any time', async () => {
  const { replies, stderr } = await converse(
    [{ jsonrpc: '2.0', id: 4, method: 'ping' }],
    { ORCA_VIDEO_STUDIO_MCP_PORT: '1' }
  )
  assert.deepEqual(replies, [{ jsonrpc: '2.0', id: 4, result: {} }])
  assert.match(stderr, /运行在降级模式/)
})

test('returns -32601 when a tool name is called directly as a JSON-RPC method', async () => {
  const { replies } = await converse(
    [{ jsonrpc: '2.0', id: 3, method: 'video.episode.list' }],
    { ORCA_VIDEO_STUDIO_MCP_PORT: '1' }
  )
  assert.equal(replies[0].id, 3)
  assert.equal(replies[0].error.code, -32601)
})

test('returns -32700 parse error for malformed JSON', async () => {
  const { replies } = await converse(['{not-json'], { ORCA_VIDEO_STUDIO_MCP_PORT: '1' })
  assert.equal(replies.length, 1)
  assert.equal(replies[0].error.code, -32700)
})

test('forwards stdio JSON-RPC to the worker HTTP endpoint when reachable without degraded warning', async () => {
  const worker = await startStubWorker()
  try {
    const { replies, stderr } = await converse(
      [
        { jsonrpc: '2.0', id: 10, method: 'ping' },
        { jsonrpc: '2.0', method: 'notifications/initialized' },
        { jsonrpc: '2.0', id: 11, method: 'tools/list' }
      ],
      { ORCA_VIDEO_STUDIO_MCP_PORT: String(worker.port) }
    )

    assert.equal(replies.length, 2)
    assert.deepEqual(replies[0], { jsonrpc: '2.0', id: 10, result: {} })
    assert.deepEqual(replies[1], {
      jsonrpc: '2.0',
      id: 11,
      result: { tools: [{ name: 'forwarded.marker' }] }
    })
    assert.doesNotMatch(stderr, /运行在降级模式/)
    assert.deepEqual(worker.seenMethods, ['ping', 'ping', 'notifications/initialized', 'tools/list'])
  } finally {
    await worker.close()
  }
})

test('reports a live worker that answers without a message instead of answering in its place', async () => {
  const worker = await startFailingWorker()
  try {
    const { replies, stderr } = await converse(
      [{ jsonrpc: '2.0', id: 20, method: 'ping' }],
      { ORCA_VIDEO_STUDIO_MCP_PORT: String(worker.port) }
    )

    // The worker is up, so this is not the degraded mode: no 降级 line, and no local ping result.
    assert.equal(replies.length, 1)
    assert.equal(replies[0].id, 20)
    assert.equal(replies[0].error.code, -32603)
    assert.match(replies[0].error.message, /HTTP 500/)
    assert.doesNotMatch(stderr, /运行在降级模式/)
  } finally {
    await worker.close()
  }
})
