// T3 at the worker seam: the eight capability Ports and the two Runner tiers (Spec §4.3, §5 T3)
// are observed only through `mountWorker`, against a real Episode folder in a temporary directory,
// a fake Provider and a stub executable that really runs. No engine CLI is mocked: each Job crosses
// a real process boundary, and the only thing that stands in for the engine is its command line
// (Spec §4.7.3), never an import of its internals.
//
// What this file pins, in the spec's own words: every Port answers `probe()` with a readable
// `remedy` when it cannot run, `plan()` splits its input into the number of Jobs §4.3.2 names, and
// `run()` executes one Job and hands back a Stage Run result. A Delivery is never rewritten, the
// inline tier never waits longer than its cap, a run nobody can claim becomes `interrupted`, and a
// manual command is something a person can paste into a shell.
import { assert, mountWorker, test, type TestWorker } from 'orca/testing'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { PortName, ProviderBinding } from './ports'
import * as main from './worker'

/** The eight Ports this ticket lands (Spec §4.3.2). `avatar-gpu` and the `launchd` tier are M3-2. */
const PORTS: readonly PortName[] = [
  'script',
  'tts',
  'render',
  'audio-mix',
  'qa',
  'review-desk',
  'delivery',
  'hygiene'
]

/** The Stage each Port is 1:1 with (Spec §4.3.2): a Port name is the kernel's, a Stage name the
 *  descriptor's, and neither may be derived from the other. Written out, not imported. */
const STAGE_OF: Record<PortName, string> = {
  script: 'script',
  tts: 'voice',
  render: 'render',
  'audio-mix': 'mix',
  qa: 'qa',
  'review-desk': 'review',
  delivery: 'delivery',
  hygiene: 'hygiene'
}

/**
 * How many Jobs `plan()` must produce for the fixture below, read off §4.3.2's Job 粒度 column:
 * one per Episode (script, audio-mix, delivery), one per Shot (render: two), one per sentence batch
 * (tts: 25 sentences at 12 per batch), one per Gate group (qa: specs, loudness), one per Note
 * (review-desk: two), one per cleanup class (hygiene: three).
 */
const JOBS_PER_PORT: Record<PortName, number> = {
  script: 1,
  tts: 3,
  render: 2,
  'audio-mix': 1,
  qa: 2,
  'review-desk': 2,
  delivery: 1,
  hygiene: 3
}

/** The Episode Spec §4.1.1's field table requires, with every optional path this ticket reads. */
const EPISODE = {
  schemaVersion: 1,
  slug: 'ep-2026-ports',
  title: '端口票',
  preset: { id: 'chaoai-v3', version: '3.0.0' },
  paths: {
    script: 'script.md',
    shots: 'shots.json',
    timeline: 'index.html',
    assets: 'assets.manifest.json',
    review: 'review/',
    deliveries: 'deliveries/'
  },
  stages: {}
}

/** 25 sentences: with a 12-sentence batch that is three voice Jobs, not one and not twenty-five. */
const SCRIPT_TEXT = Array.from({ length: 25 }, (_, index) => `第${String(index + 1)}句。`).join('')

/**
 * Everything the eight `probe()` and `plan()` cases read: a template for `script`, a two-Shot table
 * for `render`, one voice artifact for `audio-mix`, a mix and a render for `qa` and `delivery`, two
 * Notes for `review-desk`, the three cleanup classes for `hygiene`, and a Delivery `v1` that no case
 * may touch.
 */
const BASE_FILES: Record<string, string | null> = {
  'templates/script.md': '# 三月发布\n\n正文。\n',
  'script.md': SCRIPT_TEXT,
  'shots.json': JSON.stringify({
    shots: [
      { id: 'S01', from: 0, to: 2.5 },
      { id: 'S02', from: 2.5, to: 5 }
    ]
  }),
  'index.html': '<!doctype html><html></html>',
  'assets.manifest.json': JSON.stringify({ assets: [] }),
  'review/queue.jsonl': `${JSON.stringify({ id: 'N001', shot: 'S01', status: 'open' })}\n${JSON.stringify({ id: 'N002', shot: 'S02', status: 'open' })}\n`,
  'review/config.json': '{}',
  'voice/batch-01.mp3': 'mp3',
  'audio/mix.wav': 'wav',
  'render/S01.mp4': 'mp4',
  'deliveries/v1/final.mp4': 'final-v1',
  'deliveries/v1/manifest.json': JSON.stringify({ version: 'v1' }),
  '.cache/frames/0001.png': 'png',
  'deliveries/tmp/scratch.txt': 'scratch',
  'review/tmp/old.png': 'png'
}

/** The Episode folder the tests read: a temporary directory, gone when the case ends. */
const SRC_DIR = fileURLToPath(new URL('.', import.meta.url))

type Fixture = { worker: TestWorker; dir: string; tools: string }

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

/**
 * One mounted worker, one Episode folder and one folder of stub executables, all gone when the case
 * ends. `files` may hold `null` for a path the case needs absent (a script not yet written, say).
 */
async function withEpisode(
  files: Record<string, string | null>,
  run: (fixture: Fixture) => Promise<void>
): Promise<void> {
  const worker = await mountWorker(main)
  const root = mkdtempSync(join(tmpdir(), 'video-studio-ports-'))
  const dir = join(root, 'ep-2026-ports')
  const tools = join(root, 'tools')
  mkdirSync(dir, { recursive: true })
  mkdirSync(tools, { recursive: true })
  try {
    writeFileSync(join(dir, 'episode.video.json'), JSON.stringify(EPISODE, null, 2))
    for (const [relative, text] of Object.entries(files)) {
      if (text === null) continue
      const path = join(dir, relative)
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, text)
    }
    await run({ worker, dir, tools })
  } finally {
    await worker.deactivate()
    rmSync(root, { recursive: true, force: true })
  }
}

/**
 * A stand-in for one engine CLI: a real executable file, so a Job crosses a real process boundary
 * (Spec §5: 不 mock 外部引擎 CLI，用 stub 可执行文件走真实进程边界). Each body writes exactly the
 * artifact its Port declares, so a Job that lies about its outputs is caught on disk.
 */
const STUB_BODY: Record<PortName, string> = {
  script: 'out="$2"\nmkdir -p "$(dirname "$out")"\ncat "$1" > "$out"',
  tts:
    'out=""\nprev=""\nfor arg in "$@"; do\n  if [ "$prev" = "--write-media" ]; then out="$arg"; fi\n  prev="$arg"\ndone\nmkdir -p "$(dirname "$out")"\nprintf "mp3" > "$out"',
  render:
    'out=""\nprev=""\nfor arg in "$@"; do\n  if [ "$prev" = "--out" ]; then out="$arg"; fi\n  prev="$arg"\ndone\nmkdir -p "$(dirname "$out")"\nprintf "mp4" > "$out"',
  'audio-mix': 'out=""\nfor arg in "$@"; do out="$arg"; done\nmkdir -p "$(dirname "$out")"\nprintf "wav" > "$out"',
  qa: 'printf \'{"streams":[]}\\n\'',
  'review-desk': 'if [ "$1" = "status" ]; then printf "desk ok\\n"; exit 0; fi\nprintf "N001 open\\n"',
  delivery:
    'dest=""\nfor arg in "$@"; do dest="$arg"; done\nmkdir -p "$dest"\nfor arg in "$@"; do\n  case "$arg" in -*) continue ;; esac\n  if [ "$arg" != "$dest" ]; then cp -R "$arg" "$dest/"; fi\ndone',
  hygiene: 'rm -rf "$2"'
}

/** Writes one stub executable and answers its path. `--version` answers a probe, never a Job. */
function writeStub(tools: string, name: string, body: string): string {
  const path = join(tools, `${name}.sh`)
  writeFileSync(
    path,
    `#!/bin/sh\nset -e\nif [ "$1" = "--version" ]; then echo "${name} stub"; exit 0; fi\nprintf "stub-ran\\n"\n${body}\n`
  )
  chmodSync(path, 0o755)
  return path
}

/** Every Port bound to its own stub, the way a Preset binds a Provider to each Port (ADR-0005). */
function stubProviders(tools: string): Partial<Record<PortName, ProviderBinding>> {
  const providers: Partial<Record<PortName, ProviderBinding>> = {}
  for (const port of PORTS) providers[port] = { id: 'stub', program: writeStub(tools, port, STUB_BODY[port]) }
  return providers
}

/** A body with nothing in it yet: `existsSync` answers false, so a run finds no artifact. */
function missingProgram(dir: string, port: PortName): Record<string, ProviderBinding> {
  return { [port]: { id: 'stub', program: join(dir, `not-installed-${port}`) } }
}

/** Every file under `root`, with its content hash: what a rewrite of a Delivery would move. */
function treeHash(root: string): string[] {
  const lines: string[] = []
  const walk = (dir: string, prefix: string): void => {
    for (const name of readdirSync(dir).sort()) {
      const path = join(dir, name)
      const entry = prefix === '' ? name : `${prefix}/${name}`
      const stat = statSync(path)
      if (stat.isDirectory()) {
        lines.push(`${entry}/`)
        walk(path, entry)
      } else {
        lines.push(`${entry}|${sha256(readFileSync(path, 'utf8'))}`)
      }
    }
  }
  walk(root, '')
  return lines
}

/** Asks `sh` what it thinks of a command a person would paste. Empty means it parses. */
function shSyntaxProblems(command: string, tools: string): string[] {
  const file = join(tools, 'manual-command.sh')
  writeFileSync(file, `${command}\n`)
  // `sh -n` reads the script and stops: it does not run a single command in it.
  const result = spawnSync('sh', ['-n', file], { encoding: 'utf8' })
  return result.status === 0 ? [] : [result.stderr.trim()]
}

for (const port of PORTS) {
  test(`probe() says why ${port} cannot run, and remedies it in words (Spec §4.3.2)`, async () => {
    await withEpisode(BASE_FILES, async ({ worker, dir, tools }) => {
      const answer = await worker.request('port.probe', {
        dir,
        port,
        providers: missingProgram(tools, port)
      })
      if (answer.ok) assert.fail(`${port} bound to a Program that is not there cannot be available`)
      // The two facts Spec §4.3.1 requires of an unavailable Provider: a reason, and a way out.
      assert.match(answer.reason, new RegExp(`not-installed-${String(port)}`), `${port} names the Program`)
      assert.ok(answer.remedy.length >= 40, `${port} has a readable remedy: ${answer.remedy}`)
      assert.match(answer.remedy, /Preset|install|brew|point|stage/, `${port}'s remedy says what to do`)
    })
  })

  test(`plan() splits ${port} into the Jobs Spec §4.3.2 names`, async () => {
    await withEpisode(BASE_FILES, async ({ worker, dir, tools }) => {
      const plan = await worker.request('port.plan', {
        dir,
        port,
        version: 'v2',
        providers: stubProviders(tools)
      })
      if (!plan.ok) assert.fail(`${port} plans: ${plan.error.message}`)
      assert.equal(plan.jobs.length, JOBS_PER_PORT[port], `${port} Job count`)
      const ids = plan.jobs.map((job) => job.id)
      assert.equal(new Set(ids).size, ids.length, `${port} Job ids are unique`)
      for (const job of plan.jobs) {
        assert.equal(job.port, port)
        assert.equal(job.stage, STAGE_OF[port], `${port} is the ${STAGE_OF[port]} Stage, 1:1`)
        assert.ok(job.program.endsWith(`${port}.sh`), `${port} runs the Provider it was bound to`)
        assert.ok(job.args.length > 0, `${port} Job carries a command line`)
      }
    })
  })

  test(`run() executes a ${port} Job through a real process boundary`, async () => {
    // The script Stage stages its template over `script.md`, so its case starts without one.
    await withEpisode(port === 'script' ? { ...BASE_FILES, 'script.md': null } : BASE_FILES, async (fixture) => {
      const { worker, dir, tools } = fixture
      const providers = stubProviders(tools)
      const plan = await worker.request('port.plan', { dir, port, version: 'v2', providers })
      if (!plan.ok) assert.fail(`${port} plans: ${plan.error.message}`)

      const answer = await worker.request('port.run', {
        dir,
        port,
        version: 'v2',
        jobId: plan.jobs[0].id,
        fingerprint: 'sha256:t3-fixture',
        providers,
        tier: 'inline'
      })
      if (!answer.ok) assert.fail(`${port} runs: ${answer.error.message}`)

      // The stub really ran: its stdout came back through the inline Runner's pipe.
      assert.match(answer.tail.join('\n'), /stub-ran/, `${port} ran a process, not a mock`)
      assert.equal(answer.handle.tier, 'inline')
      if (answer.result.state !== 'succeeded') {
        assert.fail(`${port} should succeed: ${JSON.stringify(answer.result)}`)
      }
      assert.equal(answer.result.fingerprint, 'sha256:t3-fixture')
      assert.deepEqual(
        answer.result.outputs.map((output) => output.path),
        answer.job.outputs,
        `${port} reports the artifacts its Job declared`
      )
      for (const output of answer.result.outputs) {
        const file = join(dir, output.path)
        assert.ok(existsSync(file), `${port} produced ${output.path}`)
        assert.equal(output.bytes, statSync(file).size, `${port} ${output.path} byte count`)
        assert.equal(output.sha256, sha256(readFileSync(file, 'utf8')), `${port} ${output.path} sha256`)
      }
    })
  })
}

test('the inline tier refuses a wait longer than its cap and names the tiers that fit (Spec §4.3.4)', async () => {
  await withEpisode(BASE_FILES, async ({ worker, dir, tools }) => {
    const slow = writeStub(tools, 'slow', 'sleep 5')
    const providers = { render: { id: 'stub', program: slow } }
    const plan = await worker.request('port.plan', { dir, port: 'render', providers })
    if (!plan.ok) assert.fail(plan.error.message)

    const answer = await worker.request('port.run', {
      dir,
      port: 'render',
      jobId: plan.jobs[0].id,
      fingerprint: 'sha256:t3-fixture',
      providers,
      // A short cap stands in for the 30 s one: same branch, seconds instead of half a minute.
      waitCapMs: 250
    })
    if (!answer.ok) assert.fail(answer.error.message)
    if (answer.result.state !== 'failed') assert.fail('a Job that outlives the inline cap cannot succeed')
    assert.equal(answer.result.error.kind, 'needs-long-runner')
    assert.match(answer.result.error.message, /launchd/, 'the failure suggests the launchd tier')
    assert.match(answer.result.error.message, /manual/, 'the failure suggests the manual tier')

    // The refused run is stopped rather than left behind: nothing of it is still running.
    const after = await worker.request('runner.poll', { handle: answer.handle, waitCapMs: 2_000 })
    assert.notEqual(after.phase, 'running', 'the inline tier does not leave a Job it refuses to own')
  })
})

test('a run the inline tier cannot claim again becomes failed{interrupted:true} (Spec §4.2.3 rule 3)', async () => {
  await withEpisode(BASE_FILES, async ({ worker, dir, tools }) => {
    const slow = writeStub(tools, 'slow-render', 'sleep 5')
    const start = await worker.request('runner.start', {
      dir,
      port: 'render',
      providers: { render: { id: 'stub', program: slow } }
    })
    if (!start.ok) assert.fail(start.error.message)
    const handle = start.handle
    if (handle.pid === undefined) assert.fail('an inline handle names the process it started')

    // The queue's own order (M1-4): the handle is known before the Stage Run records it.
    const run = await worker.request('stage.run', { dir, stage: 'render', runnerId: handle.runnerId })
    if (!run.ok || run.state !== 'running') assert.fail('stage.run records the running Stage')

    // The process disappears: a person killed it, or the machine dropped it.
    spawnSync('kill', ['-9', String(handle.pid)], { encoding: 'utf8' })
    const snapshot = await worker.request('runner.poll', { handle, waitCapMs: 2_000 })
    assert.equal(snapshot.phase, 'gone', 'a process that vanished without an exit status is gone')

    // A restarted worker never opened that pipe, so it cannot claim the run (ADR-0006).
    const restarted = await mountWorker(main)
    const recovered = await restarted.request('runner.recover', { handle })
    assert.equal(recovered.handle, null, 'the inline tier cannot reattach a pipe it did not open')

    // Spec §4.2.3 rule 3: unclaimable becomes interrupted, and is not re-queued behind a person's back.
    const row = await restarted.request('stage.recover', {
      dir,
      stage: 'render',
      runnerRecovers: recovered.handle !== null
    })
    assert.deepEqual(row, { ok: true, state: 'interrupted' })
    const status = await restarted.request('stage.status', { dir })
    if (!status.ok) assert.fail(status.error.message)
    const render = status.stages.find((candidate) => candidate.name === 'render')
    if (render === undefined) assert.fail('stage.status reports render')
    assert.equal(render.state.state, 'failed')
    if (render.state.state !== 'failed') assert.fail('render is failed')
    assert.equal(render.state.interrupted, true, 'failed{interrupted:true}, not a plain failure')
    await restarted.deactivate()
  })
})

test('the manual tier prints a command sh -n accepts, and where its artifacts must land (Spec §4.3.3)', async () => {
  await withEpisode(BASE_FILES, async ({ worker, dir, tools }) => {
    const providers = stubProviders(tools)
    const answer = await worker.request('port.run', {
      dir,
      port: 'render',
      fingerprint: 'sha256:t3-fixture',
      providers,
      tier: 'manual'
    })
    if (!answer.ok) assert.fail(answer.error.message)

    // Nothing ran: a person has to be there for this one, which is what `blocked` says (Spec §4.2.1).
    assert.equal(answer.handle.tier, 'manual')
    if (answer.result.state !== 'blocked') assert.fail('a manual Job waits for a person')
    assert.equal(answer.result.reason, 'human-review')
    assert.equal(answer.result.unblockedBy, 'manual.job.completed')
    assert.deepEqual(shSyntaxProblems(answer.command, tools), [], `sh -n reads ${answer.command}`)

    // A person needs to know where to look when the command finishes.
    assert.equal(answer.expectedOutputs.length, answer.job.outputs.length)
    for (const expected of answer.expectedOutputs) {
      assert.ok(
        answer.job.outputs.some((output) => expected.endsWith(output)),
        `${expected} is one of the Job's declared artifacts`
      )
    }

    // The artifact that appears after the command was printed is the receipt; the one that was
    // already there is not (it predates the person running anything).
    writeFileSync(join(dir, answer.job.outputs[0]), 'mp4-by-hand')
    const arrived = await worker.request('runner.poll', { handle: answer.handle, waitCapMs: 0 })
    assert.equal(arrived.phase, 'succeeded')
  })
})

test('a manual Job is the default for review-desk, whose Jobs stay read-only (Spec §4.3.2)', async () => {
  await withEpisode(BASE_FILES, async ({ worker, dir, tools }) => {
    const answer = await worker.request('port.run', {
      dir,
      port: 'review-desk',
      fingerprint: 'sha256:t3-fixture',
      providers: stubProviders(tools)
    })
    if (!answer.ok) assert.fail(answer.error.message)
    assert.equal(answer.handle.tier, 'manual', 'review-desk defaults to the manual tier')
    assert.deepEqual(shSyntaxProblems(answer.command, tools), [])
  })
})

test('probe() reports a Review Desk that does not answer, and how to bring it back (Spec §4.3.2)', async () => {
  await withEpisode(BASE_FILES, async ({ worker, dir, tools }) => {
    // A CLI that exists but whose desk is down: `status` is the question that finds out.
    const down = writeStub(tools, 'desk-down', 'if [ "$1" = "status" ]; then printf "no desk\\n"; exit 3; fi')
    const answer = await worker.request('port.probe', {
      dir,
      port: 'review-desk',
      providers: { 'review-desk': { id: 'stub', program: down } }
    })
    if (answer.ok) assert.fail('a desk that does not answer status is not available')
    assert.match(answer.reason, /status/)
    assert.match(answer.reason, /4736/)
    assert.match(answer.remedy, /Review Desk/)
  })
})

test('runner.cancel() stops a run this tier owns, and poll() then finds it gone', async () => {
  await withEpisode(BASE_FILES, async ({ worker, dir, tools }) => {
    const slow = writeStub(tools, 'slow-render', 'sleep 5')
    const start = await worker.request('runner.start', {
      dir,
      port: 'render',
      providers: { render: { id: 'stub', program: slow } }
    })
    if (!start.ok) assert.fail(start.error.message)

    assert.deepEqual(await worker.request('runner.cancel', { handle: start.handle }), { ok: true })
    const after = await worker.request('runner.poll', { handle: start.handle, waitCapMs: 2_000 })
    assert.equal(after.phase, 'gone', 'a cancelled run reports no exit status of its own')
  })
})

test('nothing this ticket runs rewrites a Delivery: deliveries/v1 stays byte-identical', async () => {
  await withEpisode(BASE_FILES, async ({ worker, dir, tools }) => {
    const providers = stubProviders(tools)
    const v1 = join(dir, 'deliveries/v1')
    const before = treeHash(v1)

    for (const port of PORTS) {
      await worker.request('port.probe', { dir, port, providers })
      const plan = await worker.request('port.plan', { dir, port, version: 'v2', providers })
      if (!plan.ok) assert.fail(`${port} plans: ${plan.error.message}`)
      const answer = await worker.request('port.run', {
        dir,
        port,
        version: 'v2',
        jobId: plan.jobs[0].id,
        fingerprint: 'sha256:t3-fixture',
        providers,
        tier: 'inline',
        force: true
      })
      if (!answer.ok) assert.fail(`${port} runs: ${answer.error.message}`)
    }

    // ADR-0011 and §4.8.2: a Delivery is immutable, and no Stage in this ticket writes one.
    assert.deepEqual(treeHash(v1), before, 'deliveries/v1 must not change')
  })
})

test('publishing a Delivery writes the version it was given, and never the one beside it', async () => {
  await withEpisode(BASE_FILES, async ({ worker, dir, tools }) => {
    const providers = stubProviders(tools)
    const v1 = join(dir, 'deliveries/v1')
    const before = treeHash(v1)

    const plan = await worker.request('port.plan', { dir, port: 'delivery', version: 'v2', providers })
    if (!plan.ok) assert.fail(plan.error.message)
    const answer = await worker.request('port.run', {
      dir,
      port: 'delivery',
      version: 'v2',
      jobId: plan.jobs[0].id,
      fingerprint: 'sha256:t3-fixture',
      providers,
      tier: 'inline'
    })
    if (!answer.ok) assert.fail(answer.error.message)
    if (answer.result.state !== 'succeeded') assert.fail('delivery publishes v2')
    assert.ok(existsSync(join(dir, 'deliveries/v2')), 'v2 is the Delivery this Job published')
    assert.deepEqual(treeHash(v1), before, 'v1 is untouched by publishing v2')
  })
})

test('a Delivery version is never invented: plan() without one is refused (Spec §4.6.1)', async () => {
  await withEpisode(BASE_FILES, async ({ worker, dir, tools }) => {
    const plan = await worker.request('port.plan', { dir, port: 'delivery', providers: stubProviders(tools) })
    if (plan.ok) assert.fail('a Delivery version is always named by a person')
    assert.equal(plan.error.code, 'version-required')
  })
})

test('no module imports the engine: the command line is the whole contract (Spec §4.7.3)', () => {
  for (const name of readdirSync(SRC_DIR).filter((entry) => entry.endsWith('.ts'))) {
    const text = readFileSync(join(SRC_DIR, name), 'utf8')
    for (const match of text.matchAll(/^\s*import\s[^'"\n]*['"]([^'"]+)['"]/gm)) {
      const specifier = match[1]
      assert.ok(
        /^(?:\.\/|node:|orca(?:$|\/))/.test(specifier),
        `${name} imports ${specifier}, which is outside this plugin`
      )
      assert.equal(
        /chaoai|engine|render\.mjs|rv\.cjs|review-desk\//.test(specifier),
        false,
        `${name} imports ${specifier}, an engine internal`
      )
    }
  }
})
