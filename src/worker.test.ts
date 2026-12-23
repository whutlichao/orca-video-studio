// T8 at the worker seam: what Orca can observe of this plugin's worker through
// `mountWorker`, which calls the default-exported activate(orca) exactly as Orca does.
//
// The red lines (Spec §4.7.1, T6) are observed here the way Orca delivers them: a hook is fired
// through the worker's own `orca.hooks.on` handler, under Orca's deadline and result checks, and
// the Settings and Acceptance Tabs read the answer the worker gives. The branch readings H4 needs
// are taken from a real git repository, because that is the reading `workspace.created` caches.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer, request as httpRequest, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { JsonValue } from 'orca/host'
import { assert, mockHost, mountWorker, test, type TestWorker } from 'orca/testing'
import { parseGatesFile } from './acceptance.ts'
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

/**
 * Every file under `root`, as its relative path, its sha256 and its mtime. A scan that promises to
 * write nothing has to leave both of the last two alone, so both are in the reading.
 */
function fingerprint(root: string): Record<string, string> {
  const found: Record<string, string> = {}
  const walk = (dir: string, prefix: string): void => {
    for (const name of readdirSync(dir).sort()) {
      const path = join(dir, name)
      const stat = statSync(path)
      const key = prefix === '' ? name : `${prefix}/${name}`
      if (stat.isDirectory()) {
        found[`${key}/`] = 'directory'
        walk(path, key)
        continue
      }
      found[key] = `${createHash('sha256').update(readFileSync(path)).digest('hex')}:${stat.mtimeMs}`
    }
  }
  walk(root, '')
  return found
}

/** Every file under `root`, as paths relative to it, in byte order: the folder keys are `dir/`. */
function filesUnder(root: string): string[] {
  return Object.keys(fingerprint(root)).filter((key) => !key.endsWith('/'))
}

/** The Preset this build ships, read from the folder a person would point `video.preset.validate` at. */
const BUNDLED_PRESET_DIR = fileURLToPath(new URL('../presets/chaoai-v3', import.meta.url))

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
  // Nothing stored yet: the console lands on the first of its Tabs, 概览.
  assert.deepEqual(await worker.request('console.tab.get'), { tab: 'overview' })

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
  // `episodes` is the Tab name build 0.1.0 stored; this console draws 概览 instead, so it falls back.
  const worker = await mountWorker(main, { host: mockHost({ storage: { 'console.tab': 'episodes' } }) })
  assert.deepEqual(await worker.request('console.tab.get'), { tab: 'overview' })

  // Storage or a caller can name anything; a Tab this console does not draw is refused, not stored.
  await assert.rejects(
    () => worker.request('console.tab.set', { tab: 'timeline' as never }),
    (error: unknown) => (error as { code?: string }).code === 'invalid_params'
  )
  assert.equal(worker.host.data().storage['console.tab'], 'episodes')
  await worker.deactivate()
})

test('remembers the Episode a person picked, and refuses a slug it would hand back to stage.status', async () => {
  const worker = await mountWorker(main)
  // Nothing picked yet: `null` is not 「the first Episode in the index」, so the console can tell
  // the two apart and stay on its Overview instead of following an Episode nobody chose.
  assert.equal(await worker.request('console.episode.get'), null)

  const picked = { slug: 'ep-2026-03-launch', dir: '/episodes/ep-2026-03-launch' }
  assert.deepEqual(await worker.request('console.episode.set', picked), picked)
  assert.deepEqual(worker.host.data().storage['console.episode'], picked)
  assert.deepEqual(await worker.request('console.episode.get'), picked)
  await worker.deactivate()

  // A restart drops the worker's memory: the pick has to come back from storage.
  const restarted = await mountWorker(main, { host: mockHost({ storage: { 'console.episode': picked } }) })
  assert.deepEqual(await restarted.request('console.episode.get'), picked)
  await restarted.deactivate()

  // A slug this worker would hand to `stage.status` is kebab-case, the same rule `adopt` enforces.
  const strict = await mountWorker(main)
  await assert.rejects(
    () => strict.request('console.episode.set', { slug: '三月发布', dir: '/episodes/x' }),
    (error: unknown) => (error as { code?: string }).code === 'invalid_params'
  )
  await assert.rejects(
    () => strict.request('console.episode.set', { slug: 'ep-1', dir: '   ' }),
    (error: unknown) => (error as { code?: string }).code === 'invalid_params'
  )
  assert.equal(strict.host.data().storage['console.episode'], undefined)
  await strict.deactivate()
})

test('reads back a stored Episode it can no longer trust as null, instead of passing it on', async () => {
  // A hand edit, or a build that once stored something else: the read decodes rather than trusts.
  const unusable: JsonValue[] = [{ slug: 'Not-Kebab', dir: '/x' }, { slug: 'ep-1' }, { slug: 'ep-1', dir: '' }, 'ep-1']
  for (const stored of unusable) {
    const worker = await mountWorker(main, { host: mockHost({ storage: { 'console.episode': stored } }) })
    assert.equal(await worker.request('console.episode.get'), null, `stored ${JSON.stringify(stored)}`)
    await worker.deactivate()
  }
})

test('preset.get reports the Preset this build ships, read from its own files', async () => {
  const worker = await mountWorker(main)
  const preset = (await worker.request('preset.get')) as {
    id: string
    name: string
    version: string
    validated: boolean
    issues: string[]
    gates: number
    templates: number
    rules: number
  }

  // The folder this plugin ships: presets/chaoai-v3. Every number is a count of something on disk,
  // so a Preset edited by hand answers differently on the next read.
  assert.equal(preset.id, 'chaoai-v3')
  assert.equal(preset.name, 'ChaoAI V3')
  assert.equal(preset.version, '1.0.0')
  assert.equal(preset.validated, true)
  assert.deepEqual(preset.issues, [])
  assert.equal(preset.gates, 6, 'gates/a1-a6.json declares A1–A6')
  assert.equal(preset.templates, 3, 'script, shots and the delivery checksheet')
  assert.equal(preset.rules, 2, 'the two red lines preset.json declares')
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

test('hooks.redlines answers H1–H4 and S1–S3 as locked, with the boundary sentence and the bundled Preset', async () => {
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
  // The Preset this build ships declares its rules as data, and they are what the Tab draws on a
  // fresh start: a stored table (a person's own Preset) is what wins once there is one.
  const bundled = JSON.parse(readFileSync(join(BUNDLED_PRESET_DIR, 'preset.json'), 'utf8')) as {
    redLines: Array<{ id: string }>
  }
  assert.deepEqual(
    answer.preset.map((rule) => rule.id),
    bundled.redLines.map((rule) => rule.id),
    'the Settings Tab draws the bundled Preset red lines'
  )
  for (const rule of answer.preset) {
    assert.equal(rule.closable, true, `${rule.id} has a switch because the Preset owns it`)
    assert.equal(rule.enabled, true, `${rule.id} starts enforced`)
  }
  assert.deepEqual(answer.relaxed, [])
  assert.equal(answer.relaxedCount, 0)
  // Spec §4.7.2's two sentences reach the Settings Tab through the worker, not from the page.
  assert.match(answer.boundary, /这是网，不是沙箱/)
  assert.match(answer.saveScope, /只拦手动保存/)
  await worker.deactivate()
})

test('a Preset rule may not take H1–H4, and the door that loads it refuses the whole Preset', async () => {
  const worker = await mountWorker(main)
  const before = (await worker.request('hooks.redlines')).preset.map((rule) => rule.id)

  await assert.rejects(
    () => worker.request('hooks.preset.load', { redLines: [{ id: 'h2', match: 'rm', message: 'no' }] }),
    (error: unknown) => (error as { code?: string }).code === 'invalid_params'
  )
  // Nothing was loaded: a refused Preset does not leave half a table behind.
  assert.deepEqual(
    (await worker.request('hooks.redlines')).preset.map((rule) => rule.id),
    before,
    'a refused load leaves the table exactly as it was'
  )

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

// Spec §4.8.2 and the Settings Tab: the projects root a person configures is the one the MCP
// surface reads. Storage is the promise — a restart keeps it — and the environment is only the
// fallback, so a machine that names no folder still answers `root-unknown` instead of guessing.
test('settings.projectsRoot survives a restart and is the root POST /mcp reads', async () => {
  const configured = mkdtempSync(join(tmpdir(), 'video-studio-worker-root-settings-'))
  const previous = process.env['ORCA_VIDEO_STUDIO_ROOT']
  // Nothing names a folder: the case the ticket calls "dynamic over an empty env".
  delete process.env['ORCA_VIDEO_STUDIO_ROOT']
  try {
    writeEpisode(join(configured, EPISODE.slug))

    const first = await mountWorker(main)
    assert.deepEqual(
      await first.request('settings.projectsRoot.get'),
      { saved: null, effective: null, source: 'unset' },
      'nothing configured and nothing in the environment'
    )

    // The field trims what it is given and keeps it under a key that names no owner (ADR-0002).
    assert.deepEqual(await first.request('settings.projectsRoot.set', { path: `  ${configured}  ` }), {
      saved: configured,
      effective: configured,
      source: 'settings'
    })
    assert.equal(first.host.data().storage['settings.projectsRoot'], configured)

    // Clearing the field puts the answer back to "nothing configured" rather than to a stale path.
    assert.deepEqual(await first.request('settings.projectsRoot.set', { path: '   ' }), {
      saved: null,
      effective: null,
      source: 'unset'
    })
    await first.request('settings.projectsRoot.set', { path: configured })

    const stored = first.host.data().storage as Record<string, JsonValue>
    await first.deactivate()

    // A restart keeps the answer, and a tool call over POST /mcp reads that folder — not a
    // second, empty store and not the absent environment variable.
    const second = await mountWorker(main, { host: mockHost({ storage: { ...stored } }) })
    assert.deepEqual(await second.request('settings.projectsRoot.get'), {
      saved: configured,
      effective: configured,
      source: 'settings'
    })
    const answer = await mcpTool(await mcpPort(second), 'video.episode.list')
    assert.equal(answer['total'], 1)
    const episodes = answer['episodes'] as Array<{ slug: string; title: string; dir: string }>
    assert.equal(episodes[0].slug, EPISODE.slug)
    assert.equal(episodes[0].title, EPISODE.title)
    assert.equal(episodes[0].dir, join(configured, EPISODE.slug))
    await second.deactivate()
  } finally {
    if (previous === undefined) delete process.env['ORCA_VIDEO_STUDIO_ROOT']
    else process.env['ORCA_VIDEO_STUDIO_ROOT'] = previous
    rmSync(configured, { recursive: true, force: true })
  }
})

test('a read-only scan leaves every file and mtime in the projects root exactly as it found them', async () => {
  const worker = await mountWorker(main)
  const root = mkdtempSync(join(tmpdir(), 'video-studio-worker-scan-readonly-'))
  try {
    writeEpisode(join(root, EPISODE.slug))
    // The three other kinds a projects folder holds: a template, a shared folder and a stranger.
    mkdirSync(join(root, 'templates', 'shot-table'), { recursive: true })
    writeFileSync(join(root, 'templates', 'shot-table', 'shots.md'), '# Shot 表\n')
    mkdirSync(join(root, 'shared', 'brand'), { recursive: true })
    writeFileSync(join(root, 'shared', 'brand', 'palette.json'), '{ "canvas": "#111" }\n')
    mkdirSync(join(root, 'scratch-notes'), { recursive: true })
    writeFileSync(join(root, 'scratch-notes', 'todo.md'), '- nothing\n')

    const before = fingerprint(root)
    assert.deepEqual(await worker.request('settings.projectsRoot.set', { path: root }), {
      saved: root,
      effective: root,
      source: 'settings'
    })
    const scanned = await worker.request('index.scan', { root })
    if (!scanned.ok) assert.fail(scanned.error.message)
    assert.equal(scanned.index.root, root)
    // The folder the scan could describe from its own descriptor is declared; the three strangers
    // beside it are not, and a guess never makes a folder adoptable (Spec §4.8.1).
    assert.equal(scanned.index.counts.declared, 1, 'the Episode is the declared entry')
    assert.equal(scanned.index.entries.length, 4, 'every folder in the root is classified')

    // ADR-0011: the first look at a projects folder is a read. Content and mtime both stay put.
    assert.deepEqual(fingerprint(root), before, 'a scan wrote nothing into the folder it read')
  } finally {
    await worker.deactivate()
    rmSync(root, { recursive: true, force: true })
  }
})

test('video.preset.validate passes the bundled pack and video.preset.list finds it', async () => {
  const worker = await mountWorker(main)
  try {
    const port = await mcpPort(worker)
    // The same call a person makes from the panel: the folder the README documents.
    const validated = await mcpTool(port, 'video.preset.validate', { dir: BUNDLED_PRESET_DIR })
    assert.equal(validated['valid'], true, JSON.stringify(validated['issues']))
    assert.deepEqual(validated['issues'], [])

    const listed = await mcpTool(port, 'video.preset.list')
    const presets = listed['presets'] as Array<{ id: string; name: string; version: string; dir: string }>
    const chaoai = presets.find((preset) => preset.id === 'chaoai-v3')
    assert.ok(chaoai !== undefined, `chaoai-v3 is in ${JSON.stringify(presets)}`)
    assert.equal(chaoai.name, 'ChaoAI V3')
    assert.match(chaoai.version, /^\d+\.\d+\.\d+$/)

    // Spec §4.4.1: a Preset is data. JSON and Markdown only, no binary, no script, and no
    // folder of a person's machine baked into it.
    const files = filesUnder(BUNDLED_PRESET_DIR)
    assert.ok(files.length > 0, 'the pack has files')
    for (const file of files) {
      assert.match(file, /\.(json|md)$/, `${file} is JSON or Markdown`)
      const text = readFileSync(join(BUNDLED_PRESET_DIR, file), 'utf8')
      assert.equal(
        /\/Users\/|whutlichao/.test(text),
        false,
        `${file} names no folder or owner of a machine`
      )
    }

    // Every path the pack names points at a file in the pack, so a person who opens one finds it.
    const manifest = JSON.parse(readFileSync(join(BUNDLED_PRESET_DIR, 'preset.json'), 'utf8')) as {
      theme: string
      gates: string[]
      templates: Record<string, string>
    }
    assert.ok(existsSync(join(BUNDLED_PRESET_DIR, manifest.theme)), 'theme.json is referenced and present')
    for (const file of [...manifest.gates, ...Object.values(manifest.templates)]) {
      assert.ok(existsSync(join(BUNDLED_PRESET_DIR, file)), `${file} is referenced and present`)
    }

    // The thresholds M1-6 already judges: the same six Gates, the same numbers, read by the same
    // parser the Acceptance uses. A Pack that moved one of them would fail here before a render.
    const gatesFile = parseGatesFile(
      JSON.parse(readFileSync(join(BUNDLED_PRESET_DIR, 'gates', 'a1-a6.json'), 'utf8'))
    )
    if (!gatesFile.ok) assert.fail(gatesFile.reason)
    assert.deepEqual(
      gatesFile.gates.gates.map((gate) => gate.id),
      ['A1', 'A2', 'A3', 'A4', 'A5', 'A6']
    )
    assert.equal(gatesFile.gates.preset.id, 'chaoai-v3')
    const checks = gatesFile.gates.gates.flatMap((gate) =>
      gate.checks.map((check) => `${check.metric}:${check.compare}:${check.threshold}`)
    )
    for (const wanted of [
      'dynamicRatio:min:0.55',
      'onlineRate:min:1',
      'maxStaticSeconds:max:1.5',
      'maxSyncErrorMs:max:80',
      'peakErrorMs:max:10',
      'loudnessLufs:min:-15.05',
      'loudnessLufs:max:-13.95',
      'truePeakDbtp:max:-1.45'
    ]) {
      assert.ok(checks.includes(wanted), `the pack keeps ${wanted}`)
    }
  } finally {
    await worker.deactivate()
  }
})

test('the bundled Preset red lines load without touching H1–H4, and a person can relax one', async () => {
  const worker = await mountWorker(main)
  try {
    const presetFile = JSON.parse(readFileSync(join(BUNDLED_PRESET_DIR, 'preset.json'), 'utf8')) as {
      redLines: Array<{ id: string; match: string; message: string }>
    }
    assert.ok(presetFile.redLines.length > 0, 'the pack declares at least one rule')
    assert.ok(presetFile.redLines.length <= 2, 'a Preset this small declares one or two rules')

    const answer = await worker.request('hooks.redlines')
    assert.deepEqual(
      answer.preset.map((rule) => rule.id),
      presetFile.redLines.map((rule) => rule.id)
    )
    for (const rule of answer.preset) {
      assert.equal(
        /^(H[1-4]|S[1-3])$/.test(rule.id.toUpperCase()),
        false,
        `${rule.id} takes no reserved id`
      )
      assert.equal(rule.closable, true)
      assert.equal(rule.relaxed, false)
    }

    // Spec §4.7.1's 逐条可关: the switch works on a bundled rule exactly as on a loaded one.
    const relaxed = await worker.request('hooks.preset.set', { id: answer.preset[0].id, enabled: false })
    assert.deepEqual(relaxed.relaxed, [answer.preset[0].id])
    assert.equal(relaxed.relaxedCount, 1)
    assert.equal(relaxed.preset[0].relaxed, true)
    await worker.deactivate()
  } catch (error) {
    await worker.deactivate()
    throw error
  }
})
