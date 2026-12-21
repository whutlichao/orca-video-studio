// The MCP entry is a skeleton: it answers the handshake and offers no tools yet. Orca starts
// it as `node src/mcp-entry.mjs` and speaks JSON-RPC 2.0 over stdio, one message per line.
import { spawn } from 'node:child_process'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const entry = fileURLToPath(new URL('./mcp-entry.mjs', import.meta.url))

/** Starts the entry, writes every message, ends stdin, and answers with the parsed replies. */
function converse(messages, timeoutMs = 10_000) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [entry], { stdio: ['pipe', 'pipe', 'pipe'] })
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
        resolve(lines.map((line) => JSON.parse(line)))
      } catch (error) {
        reject(error)
      }
    })

    for (const message of messages) child.stdin.write(`${JSON.stringify(message)}\n`)
    child.stdin.end()
  })
}

test('answers the handshake and offers an empty tool list', async () => {
  const answers = await converse([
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
  ])

  // The notification is answered with nothing, so the id'd requests answer in order.
  assert.equal(answers.length, 2)
  const [initialized, tools] = answers
  assert.equal(initialized.jsonrpc, '2.0')
  assert.equal(initialized.id, 1)
  assert.equal(initialized.result.protocolVersion, '2025-06-18')
  assert.equal(initialized.result.serverInfo.name, 'video-studio')
  assert.match(initialized.result.serverInfo.version, /^\d+\.\d+\.\d+$/)
  assert.deepEqual(initialized.result.capabilities, { tools: {} })
  assert.deepEqual(tools, { jsonrpc: '2.0', id: 2, result: { tools: [] } })
})

test('answers ping, as an MCP client may ask at any time', async () => {
  const [answer] = await converse([{ jsonrpc: '2.0', id: 4, method: 'ping' }])
  assert.deepEqual(answer, { jsonrpc: '2.0', id: 4, result: {} })
})

test('calls no tool by name: the tool table arrives with M3', async () => {
  const [answer] = await converse([{ jsonrpc: '2.0', id: 3, method: 'video.episode.list' }])
  assert.equal(answer.id, 3)
  assert.equal(answer.error.code, -32601)
})
