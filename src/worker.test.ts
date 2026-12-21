// T8 at the worker seam: what Orca can observe of this plugin's worker through
// `mountWorker`, which calls the default-exported activate(orca) exactly as Orca does.
import { createServer, type Server } from 'node:http'
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import * as main from './worker'

// Every activation starts an MCP server, and this file mounts the worker a dozen times in one
// process: an ephemeral port keeps the suite off the service port a real Orca holds, and off the
// decoy the port-conflict case binds on purpose. A case that needs a known port sets its own.
process.env['ORCA_VIDEO_STUDIO_MCP_PORT'] = '0'

/** The status bar item the manifest declares and the worker keeps current. */
const STATUS_BAR_ID = 'queue'
/** The command the manifest binds to that item, run when a person presses it. */
const QUEUE_FOCUS_COMMAND = 'video-studio.queue.focus'

/** The reading an empty queue settles on: the queue reads storage before it can report it. */
const IDLE_READING = {
  id: STATUS_BAR_ID,
  text: 'Video Studio · Idle',
  tone: 'neutral',
  tooltip: 'Video Studio · no Job is running or queued'
}

/** Waits for the worker's first report: the reading comes from storage, so it lands a tick later. */
async function reported(worker: { host: { callsOf(method: string): readonly unknown[] } }): Promise<void> {
  const deadline = Date.now() + 1500
  while (worker.host.callsOf('statusBar.update').length === 0) {
    if (Date.now() > deadline) assert.fail('the worker never reported the status bar reading')
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

function occupyPort(): Promise<{ server: Server; port: number }> {
  return new Promise((resolve, reject) => {
    const decoy = createServer((_req, res) => {
      res.statusCode = 200
      res.end('busy')
    })
    decoy.once('error', reject)
    decoy.listen(0, '127.0.0.1', () => {
      const address = decoy.address()
      if (!address || typeof address !== 'object') {
        reject(new Error('decoy did not bind a port'))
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

test('activate() answers the status bar with a legal idle reading', async () => {
  const worker = await mountWorker(main)
  await reported(worker)

  const updates = worker.host.callsOf('statusBar.update')
  assert.equal(updates.length, 1)
  assert.deepEqual(updates[0], IDLE_READING)
  // Nothing the worker asked for was refused: the calls match the manifest's access.
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('keeps the activation count in storage, so a restart reads what the last start wrote', async () => {
  const first = await mountWorker(main, { host: mockHost({ storage: { 'lifecycle.activationCount': 2 } }) })
  assert.deepEqual(await first.request('status.get'), { activationCount: 3 })

  const stored = first.host.data().storage
  assert.deepEqual(stored, { 'lifecycle.activationCount': 3 })
  await first.deactivate()

  const second = await mountWorker(main, { host: mockHost({ storage: { ...stored } }) })
  assert.deepEqual(await second.request('status.get'), { activationCount: 4 })
  await second.deactivate()
})

test('remembers the Tab the console shows, so a refresh or a restart opens where the person left', async () => {
  const worker = await mountWorker(main)
  // Nothing stored yet: the console lands on the first of its five Tabs.
  assert.deepEqual(await worker.request('console.tab.get'), { tab: 'episodes' })

  assert.deepEqual(await worker.request('console.tab.set', { tab: 'acceptance' }), { tab: 'acceptance' })
  assert.deepEqual(worker.host.data().storage, {
    'lifecycle.activationCount': 1,
    'console.tab': 'acceptance'
  })
  assert.deepEqual(await worker.request('console.tab.get'), { tab: 'acceptance' })
  await worker.deactivate()

  // A restart drops the worker's memory, so the Tab must come back from storage.
  const restarted = await mountWorker(main, { host: mockHost({ storage: { 'console.tab': 'queue' } }) })
  assert.deepEqual(await restarted.request('console.tab.get'), { tab: 'queue' })
  await restarted.deactivate()
})

test('falls back to the first Tab for a stored name this build does not draw, and refuses to write it', async () => {
  const worker = await mountWorker(main, { host: mockHost({ storage: { 'console.tab': 'timeline' } }) })
  assert.deepEqual(await worker.request('console.tab.get'), { tab: 'episodes' })

  // Storage or a caller can name anything; a Tab this console does not draw is refused, not stored.
  await assert.rejects(
    () => worker.request('console.tab.set', { tab: 'timeline' as never }),
    (error: unknown) => (error as { code?: string }).code === 'invalid_params'
  )
  assert.equal(worker.host.data().storage['console.tab'], 'timeline')
  await worker.deactivate()
})

test("the status bar item's command lands the console on Queue and tells every open console", async () => {
  const worker = await mountWorker(main)
  await reported(worker)
  await worker.command(QUEUE_FOCUS_COMMAND)

  // One post to the open consoles, and the Tab is remembered for the next open or restart.
  assert.equal(worker.posts.length, 1)
  assert.equal(worker.posts[0].event, 'console.tab')
  assert.deepEqual(worker.posts[0].payload, { tab: 'queue', focus: true })
  assert.equal(worker.host.data().storage['console.tab'], 'queue')
  // Pressing the item is no reason to re-report the reading: activation made the one update.
  assert.equal(worker.host.callsOf('statusBar.update').length, 1)
  await worker.deactivate()
})

test('reports the empty queue once and leaves the reading alone for later panel traffic', async () => {
  const worker = await mountWorker(main)
  await reported(worker)
  assert.equal(worker.host.callsOf('statusBar.update').length, 1)

  await worker.request('status.get')
  await worker.request('console.tab.get')
  await worker.request('console.tab.set', { tab: 'queue' })
  await worker.request('console.tab.get')

  // Reading or picking a Tab is not a change of queue: the reading stays the one activation sent.
  assert.equal(worker.host.callsOf('statusBar.update').length, 1)
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('mcp.status reports listening on activation when the port is free', async () => {
  const previous = process.env['ORCA_VIDEO_STUDIO_MCP_PORT']
  process.env['ORCA_VIDEO_STUDIO_MCP_PORT'] = '0'
  try {
    const worker = await mountWorker(main)
    const status = await worker.request('mcp.status')
    assert.equal(status.state, 'listening')
    assert.equal(status.host, '127.0.0.1')
    assert.ok(status.port > 0)
    await worker.deactivate()
  } finally {
    if (previous === undefined) delete process.env['ORCA_VIDEO_STUDIO_MCP_PORT']
    else process.env['ORCA_VIDEO_STUDIO_MCP_PORT'] = previous
  }
})

test('exposes port_conflict to console.error, mcp.status (Settings banner), and statusBar danger tone', async () => {
  const decoy = await occupyPort()
  const previousPort = process.env['ORCA_VIDEO_STUDIO_MCP_PORT']
  const originalConsoleError = console.error
  const loggedErrors: string[] = []
  console.error = (...args: unknown[]) => {
    loggedErrors.push(args.map((arg) => String(arg)).join(' '))
  }
  process.env['ORCA_VIDEO_STUDIO_MCP_PORT'] = String(decoy.port)

  try {
    const worker = await mountWorker(main)
    const status = await worker.request('mcp.status')
    assert.equal(status.state, 'conflict')
    if (status.state !== 'conflict') return

    // 1. plugin logs via console.error
    assert.ok(
      loggedErrors.some((line) => line.includes('port_conflict') && line.includes(String(decoy.port))),
      `expected port_conflict logged to console.error, got: ${loggedErrors.join('; ')}`
    )

    // 2. Settings Tab banner via mcp.status event + request payload
    assert.equal(status.error.code, 'port_conflict')
    assert.equal(status.error.port, decoy.port)
    assert.ok('pid' in status.error)
    assert.ok('command' in status.error)
    assert.match(status.error.hint, new RegExp(String(decoy.port)))
    const mcpPosts = worker.posts.filter((post) => post.event === 'mcp.status')
    assert.equal(mcpPosts.length, 1)
    assert.deepEqual(mcpPosts[0].payload, status)

    // 3. Status bar danger tone + tooltip
    const updates = worker.host.callsOf('statusBar.update') as Array<{ tone?: string; tooltip?: string }>
    const danger = updates.find((update) => update.tone === 'danger')
    assert.ok(danger, 'expected a statusBar.update with tone: "danger"')
    assert.match(danger.tooltip ?? '', /port_conflict/)
    assert.match(danger.tooltip ?? '', new RegExp(String(decoy.port)))

    await worker.deactivate()
  } finally {
    console.error = originalConsoleError
    if (previousPort === undefined) delete process.env['ORCA_VIDEO_STUDIO_MCP_PORT']
    else process.env['ORCA_VIDEO_STUDIO_MCP_PORT'] = previousPort
    await closeServer(decoy.server)
  }
})

test('deactivate() is re-entrant', async () => {
  const worker = await mountWorker(main)
  await worker.deactivate()
  // Orca may stop a worker it already stopped; the module's own hook must not throw.
  await main.deactivate()
  await main.deactivate()
})
