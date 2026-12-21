// T8 at the worker seam: what Orca can observe of this plugin's worker through
// `mountWorker`, which calls the default-exported activate(orca) exactly as Orca does.
//
// The red lines (Spec §4.7.1, T6) are observed here the way Orca delivers them: a hook is fired
// through the worker's own `orca.hooks.on` handler, under Orca's deadline and result checks, and
// the Settings and Acceptance Tabs read the answer the worker gives. The branch readings H4 needs
// are taken from a real git repository, because that is the reading `workspace.created` caches.
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, request as httpRequest, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { JsonValue } from 'orca/host'
import { assert, mockHost, mountWorker, test, type TestWorker } from 'orca/testing'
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

/** A descriptor shaped by the field table in Spec §4.1.1, with no Stage rows yet. */
const EPISODE = {
  schemaVersion: 1,
  slug: 'ep-2026-03-launch',
  title: '三月发布',
  preset: { id: 'chaoai-v3', version: '3.0.0' },
  paths: { script: 'script.md', shots: 'shots.json', deliveries: 'deliveries/' },
  stages: {}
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

/** The port the worker's MCP server actually bound: this file pins port 0, so it is ephemeral. */
async function mcpPort(worker: TestWorker): Promise<number> {
  const status = await worker.request('mcp.status')
  if (status.state !== 'listening') assert.fail(`the MCP server is not listening: ${status.state}`)
  return status.port
}

/** One JSON-RPC 2.0 call over POST /mcp, exactly as an MCP client makes it. */
async function mcpCall(
  port: number,
  method: string,
  params: Record<string, unknown>
): Promise<Record<string, unknown>> {
  const body = await new Promise<string>((resolve, reject) => {
    const call = httpRequest(
      {
        hostname: '127.0.0.1',
        port,
        path: '/mcp',
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        timeout: 5000
      },
      (res) => {
        let data = ''
        res.setEncoding('utf8')
        res.on('data', (chunk) => {
          data += chunk
        })
        res.on('end', () => resolve(data))
        res.on('error', reject)
      }
    )
    call.on('error', reject)
    call.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }))
    call.end()
  })
  return JSON.parse(body) as Record<string, unknown>
}

/** A tool's answer, unwrapped from the JSON-RPC envelope and the MCP content block. */
async function mcpTool(
  port: number,
  name: string,
  args: Record<string, unknown> = {}
): Promise<Record<string, unknown>> {
  const answer = await mcpCall(port, 'tools/call', { name, arguments: args })
  const result = answer['result'] as { content?: Array<{ text?: string }> } | undefined
  const text = result?.content?.[0]?.text
  if (typeof text !== 'string') assert.fail(`tools/call ${name} answered without text: ${JSON.stringify(answer)}`)
  return JSON.parse(text) as Record<string, unknown>
}

/** One Episode folder with the input files the two machine-level Ports read. */
function writeEpisode(dir: string): void {
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'episode.video.json'), JSON.stringify(EPISODE, null, 2))
  writeFileSync(join(dir, 'script.md'), '# 口播稿\n')
  writeFileSync(join(dir, 'shots.json'), '{ "shots": [] }\n')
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

/** A scratch folder that no other case shares, removed when the case is done with it. */
function scratch(): string {
  return mkdtempSync(join(tmpdir(), 'video-studio-worker-hooks-'))
}

/**
 * A repository that really has an upstream, because H4's reading is a fact about git and a fixture
 * that pretended would test the fixture. `origin` is a bare sibling, `main` is pushed with `-u`.
 */
function repositoryWithUpstream(): { base: string; root: string } {
  const base = scratch()
  const remote = join(base, 'origin.git')
  const root = join(base, 'episode-w')
  mkdirSync(root)
  // Every command carries its own `cwd` (see node-builtins.d.ts): without one, `git config` would
  // write into whichever repository the test runner happens to be standing in.
  const run = (cwd: string, args: readonly string[]): void => {
    const result = spawnSync('git', args, { encoding: 'utf8', timeout: 20_000, cwd })
    if (result.status !== 0) assert.fail(`git ${args.join(' ')} failed: ${result.stderr}`)
  }
  try {
    run(base, ['init', '--bare', remote])
    run(root, ['init', '-b', 'main'])
    run(root, ['config', 'user.email', 'worker@example.test'])
    run(root, ['config', 'user.name', 'Video Studio'])
    writeFileSync(join(root, 'README.md'), '# episode\n')
    run(root, ['add', 'README.md'])
    run(root, ['commit', '-m', 'first'])
    run(root, ['remote', 'add', 'origin', remote])
    run(root, ['push', '-u', 'origin', 'main'])
  } catch (error: unknown) {
    // A half-built fixture is worse than none: it would be judged by the next case's assertions.
    rmSync(base, { recursive: true, force: true })
    throw error
  }
  return { base, root }
}

test('hooks.redlines answers H1–H4 and S1–S3 as locked, with the boundary sentence and no Preset yet', async () => {
  const worker = await mountWorker(main)
  const answer = await worker.request('hooks.redlines')

  assert.deepEqual(
    answer.hard.map((rule) => rule.id),
    ['H1', 'H2', 'H3', 'H4']
  )
  assert.deepEqual(
    answer.soft.map((rule) => rule.id),
    ['S1', 'S2', 'S3']
  )
  // A hard or soft red line has no switch anywhere: not in the answer, not in the console.
  for (const rule of [...answer.hard, ...answer.soft]) {
    assert.equal(rule.closable, false, `${rule.id} is never closable`)
    assert.equal(rule.enabled, true, `${rule.id} is always enforced`)
    assert.equal(rule.relaxed, false, `${rule.id} is never relaxed`)
  }
  assert.deepEqual(answer.preset, [], 'no Preset has declared rules yet')
  assert.deepEqual(answer.relaxed, [])
  assert.equal(answer.relaxedCount, 0)
  // Spec §4.7.2's two sentences reach the Settings Tab through the worker, not from the page.
  assert.match(answer.boundary, /这是网，不是沙箱/)
  assert.match(answer.saveScope, /只拦手动保存/)
  await worker.deactivate()
})

test('a Preset rule may not take H1–H4, and the door that loads it refuses the whole Preset', async () => {
  const worker = await mountWorker(main)

  await assert.rejects(
    () => worker.request('hooks.preset.load', { redLines: [{ id: 'h2', match: 'rm', message: 'no' }] }),
    (error: unknown) => (error as { code?: string }).code === 'invalid_params'
  )
  // Nothing was loaded: a refused Preset does not leave half a table behind.
  assert.deepEqual((await worker.request('hooks.redlines')).preset, [])

  const loaded = await worker.request('hooks.preset.load', {
    redLines: [{ id: 'no-db-drop', match: '/drop\\s+table/i', message: 'no drop table' }]
  })
  assert.deepEqual(
    loaded.preset.map((rule) => rule.id),
    ['no-db-drop']
  )
  assert.equal(loaded.preset[0].closable, true)
  await worker.deactivate()
})

test('relaxing a Preset rule survives a restart, so the count a person set is still the count', async () => {
  const first = await mountWorker(main)
  await first.request('hooks.preset.load', {
    redLines: [{ id: 'no-db-drop', match: 'drop table', message: 'no drop table' }]
  })
  const relaxed = await first.request('hooks.preset.set', { id: 'no-db-drop', enabled: false })
  assert.deepEqual(relaxed.relaxed, ['no-db-drop'])
  assert.equal(relaxed.relaxedCount, 1)

  // A hard red line has no switch: the door refuses rather than pretending to relax it.
  await assert.rejects(
    () => first.request('hooks.preset.set', { id: 'H1', enabled: false }),
    (error: unknown) => (error as { code?: string }).code === 'invalid_params'
  )

  const stored = first.host.data().storage as Record<string, JsonValue>
  await first.deactivate()

  // The next start reads the table and the switch from storage: memory alone would lose both.
  const second = await mountWorker(main, { host: mockHost({ storage: { ...stored } }) })
  const answer = await second.request('hooks.redlines')
  assert.deepEqual(
    answer.preset.map((rule) => rule.id),
    ['no-db-drop']
  )
  assert.equal(answer.preset[0].enabled, false)
  assert.equal(answer.preset[0].relaxed, true)
  assert.equal(answer.relaxedCount, 1)
  await second.deactivate()
})

test('terminal.send refuses a Delivery write and lets the person keep working everywhere else', async () => {
  const worker = await mountWorker(main)

  const denied = await worker.hooks.fire('terminal.send', {
    terminalId: 't1',
    text: 'rm -rf deliveries/v3/episode.mp4',
    enter: true,
    inputKind: 'driving'
  })
  assert.equal(denied.kind, 'deny')
  if (denied.kind === 'deny') {
    assert.match(denied.reason, /video\.delivery\.publish/)
    assert.match(denied.reason, /v4/)
  }
  // The refusal also reached the person as a notification, and that did not delay the answer.
  assert.equal(worker.host.callsOf('notifications.show').length, 1)

  const allowed = await worker.hooks.fire('terminal.send', {
    terminalId: 't1',
    text: 'cat deliveries/v3/episode.json',
    enter: true,
    inputKind: 'driving'
  })
  assert.equal(allowed.kind, 'continue')
  await worker.deactivate()
})

test('a soft red line warns and the command still goes through (Spec §4.7.1)', async () => {
  const worker = await mountWorker(main)

  const warned = await worker.hooks.fire('terminal.send', {
    terminalId: 't1',
    text: 'pkill node',
    enter: true,
    inputKind: 'driving'
  })
  // `onError: "deny"` is about a hook that times out or throws; a warning is not a refusal.
  assert.equal(warned.kind, 'continue')
  const shown = worker.host.callsOf('notifications.show') as Array<{ title: string; body: string }>
  assert.equal(shown.length, 1)
  assert.match(shown[0].title, /S1/)
  assert.match(shown[0].body, /kill <pid>/)
  await worker.deactivate()
})

test('H3 refuses a root deletion from a terminal and from an agent Bash call alike', async () => {
  const worker = await mountWorker(main)

  const terminal = await worker.hooks.fire('terminal.send', {
    terminalId: 't1',
    text: 'rm -rf /',
    enter: true,
    inputKind: 'driving'
  })
  assert.equal(terminal.kind, 'deny')
  if (terminal.kind === 'deny') assert.match(terminal.reason, /根目录/)

  const tool = await worker.hooks.fire('agent.tool.before', {
    agent: 'claude',
    workspaceId: null,
    tool: 'Bash',
    input: { command: 'rm -rf ~' }
  })
  assert.equal(tool.kind, 'deny')
  await worker.deactivate()
})

test('H4 refuses a force-push only for a branch git says has an upstream', async () => {
  const { base, root } = repositoryWithUpstream()
  try {
    const worker = await mountWorker(main)
    // `workspace.created` is the cache's door (Spec §4.7.2 rule 2): it reads the branch readings
    // once, outside any hook, and the hook below only reads what it wrote.
    await worker.emit('workspace.created', {
      workspaceId: 'w1',
      kind: 'worktree',
      path: root,
      branch: 'main'
    })

    const cache = await worker.request('hooks.cache.get')
    assert.equal(cache.workspaceRoot, root)
    assert.equal(cache.currentBranch, 'main')
    assert.deepEqual(cache.upstreamBranches, ['main'])

    const denied = await worker.hooks.fire('terminal.send', {
      terminalId: 't1',
      text: 'git push --force origin main',
      enter: true,
      inputKind: 'driving'
    })
    assert.equal(denied.kind, 'deny')
    if (denied.kind === 'deny') assert.match(denied.reason, /上游/)

    // A branch nobody pushed is not history worth protecting: the same command passes.
    const allowed = await worker.hooks.fire('terminal.send', {
      terminalId: 't1',
      text: 'git push --force origin topic',
      enter: true,
      inputKind: 'driving'
    })
    assert.equal(allowed.kind, 'continue')

    // Forgetting the workspace forgets its readings too, so nothing is judged against a stale root.
    await worker.emit('workspace.removed', { workspaceId: 'w1', kind: 'worktree', path: root })
    assert.deepEqual(await worker.request('hooks.cache.get'), {
      workspaceRoot: null,
      currentBranch: null,
      upstreamBranches: []
    })
    await worker.deactivate()
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

test('editor.save.before refuses a save into deliveries/vN and never touches an ordinary file', async () => {
  const worker = await mountWorker(main)
  await worker.emit('workspace.created', {
    workspaceId: 'w1',
    kind: 'folder',
    path: '/Users/apple/workspaces/episode-w',
    branch: 'main'
  })

  const denied = await worker.hooks.fire('editor.save.before', {
    workspaceId: 'w1',
    path: 'deliveries/v4/notes.md',
    languageId: 'markdown',
    text: ''
  })
  assert.equal(denied.kind, 'deny')
  if (denied.kind === 'deny') {
    assert.match(denied.reason, /video\.delivery\.publish/)
    assert.match(denied.reason, /只拦手动保存/)
  }

  const allowed = await worker.hooks.fire('editor.save.before', {
    workspaceId: 'w1',
    path: 'notes/ideas.md',
    languageId: 'markdown',
    text: ''
  })
  assert.equal(allowed.kind, 'continue')
  await worker.deactivate()
})

test('agent.tool.after records what it saw and refuses nothing (Spec §4.7.1 row 3)', async () => {
  const worker = await mountWorker(main)
  await worker.emit('workspace.created', {
    workspaceId: 'w1',
    kind: 'folder',
    path: '/Users/apple/workspaces/episode-w',
    branch: 'main'
  })

  const answer = await worker.hooks.fire('agent.tool.after', {
    agent: 'claude',
    workspaceId: 'w1',
    tool: 'Write',
    input: { file_path: 'deliveries/v2/a.json' },
    output: { ok: true }
  })
  // Observe only: Orca does not wait for this hook, and its answer is not a refusal.
  assert.equal(answer.kind, 'continue')

  const audit = await worker.request('hooks.audit')
  assert.equal(audit.entries.length, 1)
  assert.equal(audit.entries[0].tool, 'Write')
  assert.equal(audit.entries[0].verdict, 'deny')
  assert.equal(audit.entries[0].rule, 'H1')
  assert.match(audit.entries[0].summary, /deliveries\/v2\/a\.json/)
  await worker.deactivate()
})

test('the cache refresh asks Orca and git, and reads nothing when no workspace is focused', async () => {
  const worker = await mountWorker(main)
  // The mock host names no focused workspace, so the refresh answers the empty cache instead of
  // guessing a root: a judgement must never be made against a path nobody gave.
  assert.deepEqual(await worker.request('hooks.cache.refresh'), {
    workspaceRoot: null,
    currentBranch: null,
    upstreamBranches: []
  })
  await worker.deactivate()
})

test('POST /mcp reads the queue this worker start owns, so a tool call sees the real Jobs', async () => {
  const worker = await mountWorker(main)
  const dir = mkdtempSync(join(tmpdir(), 'video-studio-worker-mcp-queue-'))
  try {
    writeEpisode(dir)
    const first = await worker.request('queue.run', { dir, stage: 'voice' })
    if (!first.ok || first.state !== 'running') assert.fail('the first request must start a Job')
    const second = await worker.request('queue.run', { dir, stage: 'voice' })
    if (!second.ok || second.state !== 'queued') assert.fail('the second request must be queued')

    // The hard proof: the same two Jobs the worker holds, read over HTTP by a separate client.
    const answer = await mcpTool(await mcpPort(worker), 'video.queue.status')
    assert.equal(answer['ok'], true)
    const jobs = answer['jobs'] as Array<{ id: string; state: string; port: string }>
    assert.deepEqual(
      jobs.map((job) => ({ id: job.id, state: job.state, port: job.port })),
      [
        { id: first.job.id, state: 'running', port: 'tts' },
        { id: second.job.id, state: 'queued', port: 'tts' }
      ]
    )
    const ports = answer['ports'] as Array<{ port: string; waiting: number; unrecovered: boolean }>
    assert.deepEqual(
      ports.map((port) => ({ port: port.port, waiting: port.waiting, unrecovered: port.unrecovered })),
      [
        { port: 'tts', waiting: 1, unrecovered: false },
        { port: 'avatar-gpu', waiting: 0, unrecovered: false }
      ]
    )
    // The status bar reading travels with it, instead of the private context's perpetual Idle.
    const reading = answer['reading'] as { text: string; tone: string }
    assert.equal(reading.text, '▸ TTS 1/2 · GPU 0/0')
    assert.equal(reading.tone, 'accent')
  } finally {
    await worker.deactivate()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('POST /mcp reads the index a scan wrote through this worker, not a store of its own', async () => {
  const worker = await mountWorker(main)
  const root = mkdtempSync(join(tmpdir(), 'video-studio-worker-mcp-index-'))
  try {
    writeEpisode(join(root, EPISODE.slug))
    const scanned = await worker.request('index.scan', { root })
    if (!scanned.ok) assert.fail(scanned.error.message)
    assert.equal(scanned.index.root, root)

    // Without the injected storage this answers `{ episodes: [], total: 0 }`: a second, empty store.
    const answer = await mcpTool(await mcpPort(worker), 'video.episode.list')
    assert.equal(answer['total'], 1)
    const episodes = answer['episodes'] as Array<{ slug: string; title: string; dir: string }>
    assert.equal(episodes[0].slug, EPISODE.slug)
    assert.equal(episodes[0].title, EPISODE.title)
    assert.equal(episodes[0].dir, join(root, EPISODE.slug))
  } finally {
    await worker.deactivate()
    rmSync(root, { recursive: true, force: true })
  }
})
