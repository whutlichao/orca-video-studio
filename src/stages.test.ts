// T2 at the worker seam: the seven-state Stage machine (Spec §4.2, §5 T2) is observed only
// through `mountWorker`, against a real Episode folder in a temporary directory, exactly as T1
// observes the descriptor. Nothing here imports src/stages.ts's behaviour: which file the rows
// live in, how staleness is derived and how a fingerprint is assembled are that module's own
// business, and a rewrite behind the seam must not break these cases. What it does import from the
// module are types only, and only the contract's vocabulary: the nine Stage names, the seven Stage
// States, and an OutputRef — never a function, and never a seam of its own.
import { assert, mountWorker, test, type TestWorker } from 'orca/testing'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type {
  OutputRef,
  StageFinishAnswer,
  StageName,
  StageOutcome,
  StageRow,
  StageState
} from './stages'
import * as main from './worker'

/** The nine Stages of the flow, in flow order (Spec §4.3.2). Written out, not imported: this is
 *  the contract, so a rename in the module must break this case rather than follow it. */
const STAGE_ORDER: readonly StageName[] = [
  'script',
  'voice',
  'lip-sync',
  'render',
  'mix',
  'qa',
  'review',
  'delivery',
  'hygiene'
]

/** A descriptor shaped by the field table in Spec §4.1.1: the three required paths, no Stage rows. */
const EPISODE = {
  schemaVersion: 1,
  slug: 'ep-2026-03-launch',
  title: '三月发布',
  preset: { id: 'chaoai-v3', version: '3.0.0' },
  paths: { script: 'script.md', shots: 'shots.json', deliveries: 'deliveries/' },
  stages: {}
}

type EpisodeFile = {
  schemaVersion: number
  slug: string
  title: string
  preset: { id: string; version: string }
  paths: Record<string, string>
  stages: Record<string, unknown>
}

/** An Episode folder holding this descriptor plus whatever input files the case declares. */
function writeEpisode(dir: string, files: Record<string, string> = {}): void {
  writeFileSync(join(dir, 'episode.video.json'), JSON.stringify(EPISODE, null, 2))
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text)
}

/** Rewrites one field of the descriptor on disk, the way a person or another tool would. */
function editEpisode(dir: string, change: (descriptor: EpisodeFile) => void): void {
  const file = join(dir, 'episode.video.json')
  const descriptor = JSON.parse(readFileSync(file, 'utf8')) as EpisodeFile
  change(descriptor)
  writeFileSync(file, JSON.stringify(descriptor, null, 2))
}

/** One mounted worker and one Episode folder, both gone when the case ends. */
async function withEpisode(
  run: (worker: TestWorker, dir: string) => Promise<void>,
  files: Record<string, string> = {}
): Promise<void> {
  const worker = await mountWorker(main)
  const dir = mkdtempSync(join(tmpdir(), 'video-studio-stage-'))
  try {
    writeEpisode(dir, files)
    await run(worker, dir)
  } finally {
    await worker.deactivate()
    rmSync(dir, { recursive: true, force: true })
  }
}

/** The row the Pipeline Tab would read for one Stage. */
async function stageRow(worker: TestWorker, dir: string, name: StageName): Promise<StageRow> {
  const status = await worker.request('stage.status', { dir })
  if (!status.ok) assert.fail(status.error.message)
  const found = status.stages.find((row) => row.name === name)
  if (found === undefined) assert.fail(`stage.status did not report ${name}`)
  return found
}

/** Drives one Stage all the way to `succeeded`, so a later case can demote or keep it. */
async function succeed(
  worker: TestWorker,
  dir: string,
  name: StageName
): Promise<{ runId: string; fingerprint: string }> {
  const run = await worker.request('stage.run', { dir, stage: name })
  if (!run.ok || run.state !== 'running') assert.fail(`stage.run(${name}) must start it`)
  const finished = await worker.request('stage.finish', {
    dir,
    stage: name,
    stageRunId: run.stageRunId,
    result: { state: 'succeeded', fingerprint: run.fingerprint, outputs: [] }
  })
  if (!finished.ok) assert.fail(finished.error.message)
  return { runId: run.stageRunId, fingerprint: run.fingerprint }
}

/** The `stale` a row reports, failing the case when it is not stale at all. */
async function staleOf(
  worker: TestWorker,
  dir: string,
  name: StageName
): Promise<Extract<StageState, { state: 'stale' }>> {
  const row = await stageRow(worker, dir, name)
  if (row.state.state !== 'stale') assert.fail(`${name} must be stale, not ${row.state.state}`)
  return row.state
}

test('a fresh Episode has the nine Stages of the flow, all pending', async () => {
  await withEpisode(async (worker, dir) => {
    const status = await worker.request('stage.status', { dir })
    if (!status.ok) assert.fail(status.error.message)

    assert.equal(status.slug, EPISODE.slug)
    assert.deepEqual(status.preset, EPISODE.preset)
    assert.deepEqual(
      status.stages.map((row) => row.name),
      STAGE_ORDER
    )
    for (const row of status.stages) assert.deepEqual(row.state, { state: 'pending' })
  })
})

test('a successful Stage Run leaves a noop, and only force starts the Stage again', async () => {
  await withEpisode(async (worker, dir) => {
    const planned = await worker.request('stage.plan', { dir, stage: 'script' })
    if (!planned.ok) assert.fail(planned.error.message)
    // Nothing has run yet, so the Stage needs a Job; how many Provider Jobs it splits into is the
    // Port's `plan()` (Spec §4.3.2), which is M1-5.
    assert.equal(planned.state, 'runnable')
    assert.equal(planned.jobs.length, 1)
    assert.match(planned.fingerprint, /^sha256:[0-9a-f]{64}$/)

    const run = await worker.request('stage.run', { dir, stage: 'script' })
    if (!run.ok || run.state !== 'running') assert.fail('a pending Stage must start running')
    assert.equal(run.fingerprint, planned.fingerprint)
    assert.deepEqual(run.staled, [])
    assert.equal((await stageRow(worker, dir, 'script')).state.state, 'running')

    const outputs: OutputRef[] = [{ path: 'deliveries/v1/script.md', bytes: 12, sha256: 'a'.repeat(64) }]
    const finished = await worker.request('stage.finish', {
      dir,
      stage: 'script',
      stageRunId: run.stageRunId,
      result: { state: 'succeeded', fingerprint: run.fingerprint, outputs }
    })
    if (!finished.ok) assert.fail(finished.error.message)
    assert.deepEqual(finished.state, {
      state: 'succeeded',
      runId: run.stageRunId,
      fingerprint: run.fingerprint,
      outputs
    })
    assert.deepEqual((await stageRow(worker, dir, 'script')).state, finished.state)

    // Same Episode, same Stage, same fingerprint: the run it already has is the answer (Spec
    // §4.2.3 rule 4), so the plan is empty and a second run does nothing.
    const noop = await worker.request('stage.plan', { dir, stage: 'script' })
    if (!noop.ok) assert.fail(noop.error.message)
    assert.equal(noop.state, 'noop')
    assert.deepEqual(noop.jobs, [])

    const again = await worker.request('stage.run', { dir, stage: 'script' })
    if (!again.ok) assert.fail(again.error.message)
    assert.equal(again.state, 'noop')

    const forced = await worker.request('stage.run', { dir, stage: 'script', force: true })
    if (!forced.ok || forced.state !== 'running') assert.fail('force must start the Stage again')
    assert.equal((await stageRow(worker, dir, 'script')).state.state, 'running')
  })
})

test('a rerun of an upstream Stage demotes every downstream row that still trusted its result', async () => {
  await withEpisode(
    async (worker, dir) => {
      const render = await succeed(worker, dir, 'render')
      const hygiene = await succeed(worker, dir, 'hygiene')

      const rerun = await worker.request('stage.run', { dir, stage: 'script' })
      if (!rerun.ok || rerun.state !== 'running') assert.fail('script must start again')
      // The answer says what the run cost, in flow order: the downstream rows that had a result.
      assert.deepEqual(rerun.staled, [
        { stage: 'render', lastGoodRunId: render.runId },
        { stage: 'hygiene', lastGoodRunId: hygiene.runId }
      ])
      assert.equal((await stageRow(worker, dir, 'script')).state.state, 'running')

      // Spec §4.2.3 rule 1: demoted, not cleared. The run that was trusted is still named.
      const staleRender = await staleOf(worker, dir, 'render')
      assert.equal(staleRender.lastGoodRunId, render.runId)
      assert.deepEqual(staleRender.upstreamChanged, ['script'])
      assert.match(staleRender.staleSince, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)

      // A Stage that never ran stays pending; a Stage before the rerun keeps whatever it had.
      assert.equal((await stageRow(worker, dir, 'mix')).state.state, 'pending')
    },
    { 'script.md': '# 三月发布\n', 'shots.json': '{"shots":[]}' }
  )
})

test('an input whose content moved demotes the Stage that reads it, without a rerun', async () => {
  await withEpisode(
    async (worker, dir) => {
      const render = await succeed(worker, dir, 'render')
      await succeed(worker, dir, 'hygiene')

      // GLOSSARY, Stale: a Stage that was succeeded and whose input fingerprint has since changed.
      writeFileSync(join(dir, 'shots.json'), '{"shots":[{"id":"S01"}]}')

      const drifted = await staleOf(worker, dir, 'render')
      assert.equal(drifted.lastGoodRunId, render.runId)
      // The timestamps of a derived row come from the files that moved, so reading twice agrees.
      assert.equal((await staleOf(worker, dir, 'render')).staleSince, drifted.staleSince)

      // Only the Stage whose own input moved is demoted: `script` reads no file, and a Stage that
      // reads another set (`hygiene`) is not collateral.
      assert.equal((await stageRow(worker, dir, 'script')).state.state, 'pending')
      assert.equal((await stageRow(worker, dir, 'hygiene')).state.state, 'succeeded')

      // The same Stage is runnable again, and its plan says so with the new fingerprint.
      const planned = await worker.request('stage.plan', { dir, stage: 'render' })
      if (!planned.ok) assert.fail(planned.error.message)
      assert.equal(planned.state, 'runnable')
      assert.notEqual(planned.fingerprint, render.fingerprint)
    },
    { 'script.md': '# 三月发布\n', 'shots.json': '{"shots":[]}' }
  )
})

test('a Preset version bump leaves no Stage that still trusts the result it recorded', async () => {
  await withEpisode(
    async (worker, dir) => {
      const script = await succeed(worker, dir, 'script')
      const render = await succeed(worker, dir, 'render')

      editEpisode(dir, (descriptor) => {
        descriptor.preset.version = '3.1.0'
      })

      // Spec §4.2.2: the Preset's version is part of every fingerprint, so a bump moves all four
      // parts at once and every recorded result stops counting.
      assert.equal((await staleOf(worker, dir, 'script')).lastGoodRunId, script.runId)
      assert.equal((await staleOf(worker, dir, 'render')).lastGoodRunId, render.runId)
      assert.equal((await stageRow(worker, dir, 'mix')).state.state, 'pending')

      const status = await worker.request('stage.status', { dir })
      if (!status.ok) assert.fail(status.error.message)
      assert.deepEqual(status.preset, { id: 'chaoai-v3', version: '3.1.0' })
    },
    { 'script.md': '# 三月发布\n', 'shots.json': '{"shots":[]}' }
  )
})

test('a blocked Stage must say what for, and what would unblock it, in terms a machine can act on', async () => {
  await withEpisode(async (worker, dir) => {
    const run = await worker.request('stage.run', { dir, stage: 'script' })
    if (!run.ok || run.state !== 'running') assert.fail('script must be running')

    // Spec §4.2.1: `blocked` is 等**人**, so it must say which kind of wait and exactly what
    // would end it. `reason` is a closed set and `unblockedBy` a predicate, because the Pipeline
    // Tab and an agent both have to act on it without reading prose.
    const malformed: unknown[] = [
      { state: 'blocked', reason: 'human-review' },
      { state: 'blocked', unblockedBy: 'acceptance.approved' },
      { state: 'blocked', reason: 'human-review', unblockedBy: '等 Owner 审片通过' },
      { state: 'blocked', reason: 'waiting for Royce', unblockedBy: 'acceptance.approved' }
    ]
    for (const result of malformed) {
      const refused: StageFinishAnswer = await worker.request('stage.finish', {
        dir,
        stage: 'script',
        stageRunId: run.stageRunId,
        result: result as StageOutcome
      })
      if (refused.ok) assert.fail(`a malformed block must be refused: ${JSON.stringify(result)}`)
      assert.equal(refused.error.code, 'outcome-invalid')
    }
    // Four refusals, four writes not made: the Stage is still the run that is going.
    assert.equal((await stageRow(worker, dir, 'script')).state.state, 'running')

    const blocked = await worker.request('stage.finish', {
      dir,
      stage: 'script',
      stageRunId: run.stageRunId,
      result: { state: 'blocked', reason: 'human-review', unblockedBy: 'acceptance.approved' }
    })
    if (!blocked.ok) assert.fail(blocked.error.message)
    if (blocked.state.state !== 'blocked') assert.fail(`script must end blocked, not ${blocked.state.state}`)
    assert.equal(blocked.state.reason, 'human-review')
    assert.equal(blocked.state.unblockedBy, 'acceptance.approved')
    assert.match(blocked.state.since, /Z$/)

    // A comparison is a predicate too (Spec §4.2.1's own `gate:lufs>=-14.5` shape).
    const gate = await worker.request('stage.finish', {
      dir,
      stage: 'hygiene',
      result: { state: 'blocked', reason: 'external-approval', unblockedBy: 'gate:lufs>=-14.5' }
    })
    if (!gate.ok) assert.fail(gate.error.message)
    if (gate.state.state !== 'blocked') assert.fail('hygiene must end blocked')
    assert.equal(gate.state.unblockedBy, 'gate:lufs>=-14.5')
  })
})

test('a failure must carry an error a person can act on, and a skip must say why', async () => {
  await withEpisode(async (worker, dir) => {
    // A skip is a decision about a Stage that never ran, so it needs no Stage Run behind it.
    const noReason = await worker.request('stage.finish', {
      dir,
      stage: 'hygiene',
      result: { state: 'skipped' } as never
    })
    if (noReason.ok) assert.fail('a skip without its reason must be refused')
    assert.equal(noReason.error.code, 'outcome-invalid')
    assert.equal((await stageRow(worker, dir, 'hygiene')).state.state, 'pending')

    const skipped = await worker.request('stage.finish', {
      dir,
      stage: 'hygiene',
      result: { state: 'skipped', skipReason: '本期没有可回收的缓存' }
    })
    if (!skipped.ok) assert.fail(skipped.error.message)
    assert.deepEqual(skipped.state, { state: 'skipped', skipReason: '本期没有可回收的缓存' })
    // Changing your mind is not locked out: Spec §4.2.1's table lets `skipped` reach `running`
    // through `pending`, and both steps are legal.
    const unskipped = await worker.request('stage.run', { dir, stage: 'hygiene' })
    if (!unskipped.ok || unskipped.state !== 'running') assert.fail('a skipped Stage must be runnable')

    const run = await worker.request('stage.run', { dir, stage: 'script' })
    if (!run.ok || run.state !== 'running') assert.fail('script must be running')

    // Spec §4.2.1: `failed` is 有错要修, so it must name the error; the machine stamps `at`.
    const noError = await worker.request('stage.finish', {
      dir,
      stage: 'script',
      stageRunId: run.stageRunId,
      result: { state: 'failed' } as never
    })
    if (noError.ok) assert.fail('a failure without an error must be refused')
    assert.equal(noError.error.code, 'outcome-invalid')
    assert.equal((await stageRow(worker, dir, 'script')).state.state, 'running')

    const failed = await worker.request('stage.finish', {
      dir,
      stage: 'script',
      stageRunId: run.stageRunId,
      result: { state: 'failed', error: { kind: 'needs-long-runner', message: '30s is the inline tier limit.' } }
    })
    if (failed.ok === false) assert.fail(failed.error.message)
    if (failed.state.state !== 'failed') assert.fail(`script must end failed, not ${failed.state.state}`)
    assert.equal(failed.state.error.kind, 'needs-long-runner')
    assert.equal(failed.state.error.message, '30s is the inline tier limit.')
    assert.match(failed.state.error.at, /Z$/)
    // An ordinary failure is a thing to fix, not a run nobody can account for.
    assert.equal(failed.state.interrupted, undefined)
  })
})

test('a missing input fails the Stage as missing-input, and never passes for a changed fingerprint', async () => {
  await withEpisode(
    async (worker, dir) => {
      await succeed(worker, dir, 'voice')

      // Spec §4.2.2: 输入文件缺失 is `failed{kind:"missing-input"}`, explicitly not a fingerprint
      // change — so the recorded result is not demoted to stale even though it cannot be re-hashed.
      rmSync(join(dir, 'script.md'))
      assert.equal((await stageRow(worker, dir, 'voice')).state.state, 'succeeded')

      // Asking to run it again is where the missing file is reported, and it is a failure.
      const run = await worker.request('stage.run', { dir, stage: 'voice', force: true })
      if (run.ok) assert.fail('a Stage whose declared input is gone cannot run')
      assert.equal(run.error.code, 'missing-input')
      assert.match(run.error.message, /script\.md/)

      const failed = await stageRow(worker, dir, 'voice')
      if (failed.state.state !== 'failed') assert.fail(`voice must be failed, not ${failed.state.state}`)
      assert.equal(failed.state.error.kind, 'missing-input')
      assert.match(failed.state.error.message, /script\.md/)
      assert.match(failed.state.error.at, /Z$/)
    },
    { 'script.md': '# 三月发布\n' }
  )
})

test('a restarted worker keeps watching a Stage Run whose Runner can still claim it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'video-studio-stage-'))
  try {
    writeEpisode(dir)
    const first = await mountWorker(main)
    await first.request('stage.run', { dir, stage: 'script', runnerId: 'launchd:4711' })
    // The restart Orca does on every save: the worker's memory is gone, the Episode is not.
    await first.deactivate()

    const restarted = await mountWorker(main)
    try {
      assert.equal((await stageRow(restarted, dir, 'script')).state.state, 'running')

      const recovered = await restarted.request('stage.recover', {
        dir,
        stage: 'script',
        runnerRecovers: true
      })
      if (!recovered.ok) assert.fail(recovered.error.message)
      assert.equal(recovered.state, 'observing')
      assert.equal((await stageRow(restarted, dir, 'script')).state.state, 'running')

      // One run, one bill: even a recovered Stage is not started a second time.
      const again = await restarted.request('stage.run', { dir, stage: 'script' })
      if (again.ok) assert.fail('a recovered run must not be started twice')
      assert.equal(again.error.code, 'unrecovered-run')

      // A run that never named its Runner has no handle to hand back, whatever the Runner says.
      const unowned = await restarted.request('stage.run', { dir, stage: 'hygiene' })
      if (!unowned.ok || unowned.state !== 'running') assert.fail('hygiene must start running')
      const lost = await restarted.request('stage.recover', {
        dir,
        stage: 'hygiene',
        runnerRecovers: true
      })
      if (!lost.ok) assert.fail(lost.error.message)
      assert.equal(lost.state, 'interrupted')
    } finally {
      await restarted.deactivate()
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a run nobody can claim fails as interrupted and cannot be queued again', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'video-studio-stage-'))
  try {
    writeEpisode(dir)
    const first = await mountWorker(main)
    await first.request('stage.run', { dir, stage: 'script', runnerId: 'inline:7' })
    await first.deactivate()

    const restarted = await mountWorker(main)
    try {
      const lost = await restarted.request('stage.recover', {
        dir,
        stage: 'script',
        runnerRecovers: false
      })
      if (!lost.ok) assert.fail(lost.error.message)
      assert.equal(lost.state, 'interrupted')

      const row = await stageRow(restarted, dir, 'script')
      if (row.state.state !== 'failed') assert.fail(`script must end failed, not ${row.state.state}`)
      // Spec §4.2.3 rule 3: not a plain failure — it may still be running outside, so it says so.
      assert.equal(row.state.interrupted, true)
      assert.equal(row.state.error.kind, 'interrupted')
      assert.match(row.state.error.message, /manual/)
      assert.match(row.state.error.at, /Z$/)

      // And the queue cannot be talked past it, force or no force (Spec §4.10 guard 2).
      const again = await restarted.request('stage.run', { dir, stage: 'script', force: true })
      if (again.ok) assert.fail('an interrupted run must not be queued again')
      assert.equal(again.error.code, 'unrecovered-run')

      const planned = await restarted.request('stage.plan', { dir, stage: 'script' })
      if (planned.ok) assert.fail('an interrupted run must not be planned either')
      assert.equal(planned.error.code, 'unrecovered-run')

      const settled = await restarted.request('stage.recover', {
        dir,
        stage: 'script',
        runnerRecovers: false
      })
      if (!settled.ok) assert.fail(settled.error.message)
      assert.equal(settled.state, 'nothing-to-recover')
    } finally {
      await restarted.deactivate()
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a Stage name outside the nine is refused, so a typo cannot invent a Stage', async () => {
  await withEpisode(async (worker, dir) => {
    const refused = await worker.request('stage.run', { dir, stage: 'render-final' as never })
    if (refused.ok) assert.fail('a tenth Stage must not exist')
    assert.equal(refused.error.code, 'stage-unknown')

    const planned = await worker.request('stage.plan', { dir, stage: 'Script' as never })
    if (planned.ok) assert.fail('a Stage name is case-sensitive contract')
    assert.equal(planned.error.code, 'stage-unknown')

    // Nothing was invented on the way out: the table is still the nine, all pending.
    const status = await worker.request('stage.status', { dir })
    if (!status.ok) assert.fail(status.error.message)
    assert.deepEqual(
      status.stages.map((row) => row.name),
      STAGE_ORDER
    )
  })
})

test('an Episode read from a deprecated alias stays read-only: a read answers, a write is refused', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'video-studio-stage-'))
  const alias = 'ep-2026-03-launch.chaoai.json'
  try {
    writeFileSync(join(dir, alias), JSON.stringify(EPISODE, null, 2))
    const worker = await mountWorker(main)
    try {
      // Reading is where the alias's seven states come from, and it writes nothing (Spec §4.6.1).
      const status = await worker.request('stage.status', { dir })
      if (!status.ok) assert.fail(status.error.message)
      assert.equal(status.stages.length, 9)

      // Writing is not on offer: Spec §4.1.2 keeps an alias read-only and makes migration an
      // explicit act, so a Stage request must not leave a canonical file behind by itself.
      const run = await worker.request('stage.run', { dir, stage: 'script' })
      if (run.ok) assert.fail('a read-only descriptor must not be written by a Stage request')
      assert.equal(run.error.code, 'stage-unwritable')
      assert.match(run.error.message, /migrate/)
      assert.deepEqual(readdirSync(dir), [alias])
    } finally {
      await worker.deactivate()
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
