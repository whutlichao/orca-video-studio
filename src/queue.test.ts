// T8 at the worker seam: the machine-level serial queue (Spec §4.10 guard 1 and guard 2) and the
// status bar reading built on it (guard 3), observed only through `mountWorker` against a real
// Episode folder in a temporary directory, exactly as T2 observes the Stage machine. Nothing here
// reaches inside src/queue.ts: where the queue is persisted, how a Job is encoded and how the
// reading is assembled are that module's own business, and a rewrite behind the seam must not break
// these cases. What it imports are types only — the contract's vocabulary, never a function.
import { assert, mockHost, mountWorker, test, type TestWorker } from 'orca/testing'
import type { JsonValue } from 'orca/host'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { StageName, StageRow } from './stages'
import * as main from './worker'

/** A descriptor shaped by the field table in Spec §4.1.1, with no Stage rows yet. */
const EPISODE = {
  schemaVersion: 1,
  slug: 'ep-2026-03-launch',
  title: '三月发布',
  preset: { id: 'chaoai-v3', version: '3.0.0' },
  paths: { script: 'script.md', shots: 'shots.json', deliveries: 'deliveries/' },
  stages: {}
}

/** One Episode folder with the input files the two machine-level Ports read. */
function writeEpisode(dir: string): void {
  writeFileSync(join(dir, 'episode.video.json'), JSON.stringify(EPISODE, null, 2))
  writeFileSync(join(dir, 'script.md'), '# 口播稿\n')
  writeFileSync(join(dir, 'shots.json'), '{ "shots": [] }\n')
}

/** One mounted worker and one Episode folder, both gone when the case ends. */
async function withQueue(run: (worker: TestWorker, dir: string) => Promise<void>): Promise<void> {
  const worker = await mountWorker(main)
  const dir = mkdtempSync(join(tmpdir(), 'video-studio-queue-'))
  try {
    writeEpisode(dir)
    await run(worker, dir)
  } finally {
    await worker.deactivate()
    rmSync(dir, { recursive: true, force: true })
  }
}

/** Waits until `ready` holds, with a deadline: no sleeps in the case, and no hanging either. */
async function until(ready: () => boolean, what: string, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!ready()) {
    if (Date.now() > deadline) assert.fail(`timed out waiting for ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

/** The Stage table the Pipeline Tab would read, through the worker's own handler. */
async function stageRows(worker: TestWorker, dir: string): Promise<StageRow[]> {
  const status = await worker.request('stage.status', { dir })
  if (!status.ok) assert.fail(status.error.message)
  return status.stages
}

/** The names of the Stages the descriptor currently records as `running`, in flow order. */
async function runningStages(worker: TestWorker, dir: string): Promise<StageName[]> {
  const rows = await stageRows(worker, dir)
  return rows.filter((row) => row.state.state === 'running').map((row) => row.name)
}

test('a second run request on a busy Port is queued, never started beside the first', async () => {
  await withQueue(async (worker, dir) => {
    const first = await worker.request('queue.run', { dir, stage: 'voice' })
    if (!first.ok) assert.fail(first.error.message)
    if (first.state !== 'running') assert.fail('the first request must start a Job')

    // Same Port, same Stage: the second request must come back queued, not running.
    const second = await worker.request('queue.run', { dir, stage: 'voice' })
    if (!second.ok) assert.fail(second.error.message)
    assert.equal(second.state, 'queued')
    if (second.state !== 'queued') assert.fail('the second request must be queued')
    assert.equal(second.ahead, 1)

    // The hard single-flight proof: one running Stage row, and the second request wrote no run.
    assert.deepEqual(await runningStages(worker, dir), ['voice'])
    const queue = await worker.request('queue.get')
    const tts = queue.ports.find((port) => port.port === 'tts')
    if (tts === undefined) assert.fail('queue.get did not report the tts Port')
    assert.equal(tts.running?.stage, 'voice')
    assert.equal(tts.waiting, 1)
    assert.equal(tts.unrecovered, false)

    // The reading a busy TTS Port and an idle GPU Port give (Spec §4.10 guard 3).
    assert.equal(queue.reading.text, '▸ TTS 1/2 · GPU 0/0')
    assert.equal(queue.reading.tone, 'accent')

    // Settling the first Job promotes the queued one instead of losing it, and the Stage Run the
    // first Job wrote is the one that settled: the second request never reached the machine.
    const finished = await worker.request('queue.finish', {
      jobId: first.job.id,
      result: { state: 'succeeded', fingerprint: first.fingerprint, outputs: [] }
    })
    if (!finished.ok) assert.fail(finished.error.message)
    assert.equal(finished.state, 'succeeded')
    if (finished.started === null) assert.fail('the queued Job must start once the Port is free')
    assert.equal(finished.started.id === first.job.id, false)
    assert.deepEqual(await runningStages(worker, dir), ['voice'])

    const after = await worker.request('queue.get')
    assert.deepEqual(
      after.jobs.map((job) => ({ state: job.state, ahead: job.ahead ?? null })),
      [{ state: 'running', ahead: null }]
    )
  })
})

test('the two machine-level Ports run side by side: TTS and GPU never share a slot', async () => {
  await withQueue(async (worker, dir) => {
    const voice = await worker.request('queue.run', { dir, stage: 'voice' })
    const lipSync = await worker.request('queue.run', { dir, stage: 'lip-sync' })
    if (!voice.ok || voice.state !== 'running') assert.fail('voice must start on a free tts Port')
    if (!lipSync.ok || lipSync.state !== 'running') assert.fail('lip-sync must start on a free GPU Port')

    const queue = await worker.request('queue.get')
    assert.equal(queue.reading.text, '▸ TTS 1/1 · GPU 1/1')
    assert.deepEqual(
      queue.ports.map((port) => ({ port: port.port, waiting: port.waiting, running: port.running?.stage })),
      [
        { port: 'tts', waiting: 0, running: 'voice' },
        { port: 'avatar-gpu', waiting: 0, running: 'lip-sync' }
      ]
    )
  })
})

test('a Stage whose Port is not machine-serialized is refused, so no Job is invented', async () => {
  await withQueue(async (worker, dir) => {
    // `render` runs on its own Port (Spec §4.3.2) and is not one of the two shared-resource Ports
    // this queue serializes; asking the queue to start it would claim a slot it does not need.
    const answer = await worker.request('queue.run', { dir, stage: 'render' })
    assert.equal(answer.ok, false)
    if (answer.ok) assert.fail('render must not be admitted into the machine-level queue')
    assert.equal(answer.error.code, 'port-not-serialized')

    const queue = await worker.request('queue.get')
    assert.deepEqual(queue.jobs, [])
    assert.deepEqual(await runningStages(worker, dir), [])
  })
})

test('a run no worker can claim refuses new work with unrecovered-run until a person acts', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'video-studio-queue-'))
  writeEpisode(dir)
  try {
    // One worker starts a Job on the tts Port and is then gone, as a disable or a save would leave it.
    const first = await mountWorker(main)
    const started = await first.request('queue.run', { dir, stage: 'voice' })
    if (!started.ok || started.state !== 'running') assert.fail('the first worker must start the Job')
    // The mock types the bag as `unknown` per key, because a plugin may store anything; the queue
    // only ever writes JSON, so handing its own storage back to the next start is exact.
    const stored = first.host.data().storage as Record<string, JsonValue>
    await first.deactivate()

    const restarted = await mountWorker(main, { host: mockHost({ storage: { ...stored } }) })
    try {
      const queue = await restarted.request('queue.get')
      const tts = queue.ports.find((port) => port.port === 'tts')
      if (tts === undefined) assert.fail('queue.get did not report the tts Port')
      // The row is still `running`, but this worker never started it: nobody can claim it.
      assert.equal(tts.unrecovered, true)
      assert.equal(tts.waiting, 0)
      assert.deepEqual(tts.running?.actions, ['recover', 'cancel'])
      // Spec §4.10: a failed run and an unclaimable one are both `danger`.
      assert.equal(queue.reading.tone, 'danger')
      assert.match(queue.reading.tooltip, /recover or cancel/i)

      // Guard 2: the Port refuses rather than queueing a second run behind the unknown one.
      const refused = await restarted.request('queue.run', { dir, stage: 'voice' })
      assert.equal(refused.ok, false)
      if (refused.ok) assert.fail('a Port with an unclaimable run must not accept another')
      assert.equal(refused.error.code, 'unrecovered-run')
      // Nothing was started and nothing was queued: the refusal is the whole answer.
      assert.deepEqual(await runningStages(restarted, dir), ['voice'])
      const afterRefusal = await restarted.request('queue.get')
      assert.deepEqual(
        afterRefusal.jobs.map((job) => job.state),
        ['running']
      )

      // Recovering claims the same run again: the Port stays busy, but its actions narrow to cancel.
      const target = afterRefusal.jobs[0]
      const recovered = await restarted.request('queue.recover', { jobId: target.id })
      if (!recovered.ok) assert.fail(recovered.error.message)
      assert.equal(recovered.state, 'observing')
      const claimed = await restarted.request('queue.get')
      assert.equal(claimed.ports.find((port) => port.port === 'tts')?.unrecovered, false)
      assert.deepEqual(claimed.jobs[0].actions, ['cancel'])
      // Only now does a second request take a place in line, and it still does not start.
      const queued = await restarted.request('queue.run', { dir, stage: 'voice' })
      if (!queued.ok) assert.fail(queued.error.message)
      assert.equal(queued.state, 'queued')
      assert.deepEqual(await runningStages(restarted, dir), ['voice'])
    } finally {
      await restarted.deactivate()
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('cancelling closes the Stage Run it cannot watch, and lets the next Job on the Port start', async () => {
  await withQueue(async (worker, dir) => {
    const first = await worker.request('queue.run', { dir, stage: 'voice' })
    if (!first.ok || first.state !== 'running') assert.fail('the first request must start a Job')
    const queued = await worker.request('queue.run', { dir, stage: 'voice' })
    if (!queued.ok || queued.state !== 'queued') assert.fail('the second request must be queued')

    const cancelled = await worker.request('queue.cancel', { jobId: first.job.id })
    if (!cancelled.ok) assert.fail(cancelled.error.message)
    assert.equal(cancelled.state, 'cancelled')
    // The Port moves on: the waiting Job starts, so a cancel never leaves a Port idle with work.
    if (cancelled.started === null) assert.fail('the waiting Job must start once the cancel frees the Port')
    assert.equal(cancelled.started.id === first.job.id, false)

    // The descriptor does not keep claiming the run nobody watches: it is closed as cancelled.
    const voiceAfterCancel = (await stageRows(worker, dir)).find((row) => row.name === 'voice')
    if (voiceAfterCancel === undefined) assert.fail('stage.status did not report voice')
    assert.equal(voiceAfterCancel.state.state, 'running')

    // Cancelling the promoted Job closes that Stage Run too and leaves the queue empty.
    const dropped = await worker.request('queue.cancel', { jobId: cancelled.started.id })
    if (!dropped.ok) assert.fail(dropped.error.message)
    assert.equal(dropped.state, 'cancelled')
    assert.equal(dropped.started, null)
    const voiceAtEnd = (await stageRows(worker, dir)).find((row) => row.name === 'voice')
    if (voiceAtEnd === undefined) assert.fail('stage.status did not report voice')
    assert.equal(voiceAtEnd.state.state, 'failed')
    if (voiceAtEnd.state.state !== 'failed') assert.fail('a cancelled run closes as failed')
    assert.equal(voiceAtEnd.state.error.kind, 'cancelled')

    const queue = await worker.request('queue.get')
    assert.deepEqual(queue.jobs, [])
    assert.equal(queue.reading.text, 'Video Studio · Idle')
    // A Job the queue does not hold is refused by name, not quietly treated as cancelled.
    const unknown = await worker.request('queue.cancel', { jobId: 'job-nothing' })
    assert.equal(unknown.ok, false)
    if (unknown.ok) assert.fail('an unknown Job must not answer cancelled')
    assert.equal(unknown.error.code, 'job-unknown')
  })
})

test('a disable and re-enable picks the queue up where it stopped, instead of starting over', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'video-studio-queue-'))
  writeEpisode(dir)
  try {
    const first = await mountWorker(main)
    const running = await first.request('queue.run', { dir, stage: 'voice' })
    if (!running.ok || running.state !== 'running') assert.fail('the first request must start a Job')
    const waiting = await first.request('queue.run', { dir, stage: 'voice' })
    if (!waiting.ok || waiting.state !== 'queued') assert.fail('the second request must be queued')

    // Only the plugin's own storage survives, and every key in it belongs to the queue or the
    // activation count: no publisher and no owner is baked into a key (ADR-0002).
    const stored = first.host.data().storage as Record<string, JsonValue>
    assert.deepEqual(Object.keys(stored).sort(), ['lifecycle.activationCount', 'queue.jobs'])
    for (const key of Object.keys(stored)) {
      assert.equal(/local|whutlichao/i.test(key), false, `${key} names a publisher or an owner`)
    }
    await first.deactivate()

    // Re-enabled: the same storage, a new worker start. The Jobs are still there, in order.
    const again = await mountWorker(main, { host: mockHost({ storage: { ...stored } }) })
    try {
      const picked = await again.request('queue.get')
      assert.deepEqual(
        picked.jobs.map((job) => ({ id: job.id, state: job.state, ahead: job.ahead ?? null })),
        [
          { id: running.job.id, state: 'running', ahead: null },
          { id: waiting.job.id, state: 'queued', ahead: 1 }
        ]
      )
      // The waiting Job kept the Episode and the instant it was asked for: nothing was re-requested.
      assert.equal(picked.jobs[1].dir, dir)
      assert.equal(picked.jobs[1].episode, waiting.job.episode)
      assert.equal(picked.jobs[1].requestedAt, waiting.job.requestedAt)

      // Recovering the run and settling it starts the waiting Job on the Port: the queue continues
      // from the persisted Stage Run rather than making a person ask again.
      const claim = await again.request('queue.recover', { jobId: running.job.id })
      if (!claim.ok) assert.fail(claim.error.message)
      const settled = await again.request('queue.finish', {
        jobId: running.job.id,
        result: { state: 'succeeded', fingerprint: running.fingerprint, outputs: [] }
      })
      if (!settled.ok) assert.fail(settled.error.message)
      if (settled.started === null) assert.fail('the persisted waiting Job must start after the settle')
      assert.equal(settled.started.id === running.job.id, false)
      assert.equal(settled.started.requestedAt, waiting.job.requestedAt)

      const resumed = await again.request('queue.get')
      assert.deepEqual(
        resumed.jobs.map((job) => job.state),
        ['running']
      )
      // The Stage machine agrees: the Stage Run the resumed Job started is the one `running` now.
      assert.deepEqual(await runningStages(again, dir), ['voice'])
    } finally {
      await again.deactivate()
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the reading walks neutral, accent, warning and danger as the queue changes', async () => {
  await withQueue(async (worker, dir) => {
    // Empty: nothing to look at, so `neutral` (Spec §4.10 guard 3).
    const idle = await worker.request('queue.get')
    assert.deepEqual(
      { text: idle.reading.text, tone: idle.reading.tone },
      { text: 'Video Studio · Idle', tone: 'neutral' }
    )

    // A Job running: `accent`, and the reading counts it.
    const voice = await worker.request('queue.run', { dir, stage: 'voice' })
    if (!voice.ok || voice.state !== 'running') assert.fail('voice must start on a free Port')
    const running = await worker.request('queue.get')
    assert.deepEqual(
      { text: running.reading.text, tone: running.reading.tone },
      { text: '▸ TTS 1/1 · GPU 0/0', tone: 'accent' }
    )

    // A Job waiting on a person: `warning`, and the reason is in the tooltip, not a bare colour.
    const blocked = await worker.request('queue.finish', {
      jobId: voice.job.id,
      result: { state: 'blocked', reason: 'human-review', unblockedBy: 'acceptance.approved' }
    })
    if (!blocked.ok) assert.fail(blocked.error.message)
    const waiting = await worker.request('queue.get')
    assert.equal(waiting.reading.tone, 'warning')
    assert.match(waiting.reading.tooltip, /blocked: human-review/)

    // A failed Job outranks the blocked one: `danger` is whatever needs fixing first.
    const lipSync = await worker.request('queue.run', { dir, stage: 'lip-sync' })
    if (!lipSync.ok || lipSync.state !== 'running') assert.fail('lip-sync must start on a free GPU Port')
    const failed = await worker.request('queue.finish', {
      jobId: lipSync.job.id,
      result: { state: 'failed', error: { kind: 'avatar-service-down', message: 'no free GPU slot' } }
    })
    if (!failed.ok) assert.fail(failed.error.message)
    const bad = await worker.request('queue.get')
    assert.equal(bad.reading.tone, 'danger')
    assert.equal(bad.reading.text, '▸ TTS 0/1 · GPU 0/1')
    assert.match(bad.reading.tooltip, /failed: avatar-service-down/)
  })
})

test('the tooltip names the active Job and says when a Port has two Jobs contending for it', async () => {
  await withQueue(async (worker, dir) => {
    const first = await worker.request('queue.run', { dir, stage: 'voice' })
    if (!first.ok || first.state !== 'running') assert.fail('voice must start on a free Port')
    const second = await worker.request('queue.run', { dir, stage: 'voice' })
    if (!second.ok || second.state !== 'queued') assert.fail('the second request must be queued')

    const queue = await worker.request('queue.get')
    // The active Job is named, with the Episode it belongs to, so a tooltip answers "what is using
    // the GPU" without opening the console.
    assert.match(queue.reading.tooltip, /TTS · voice · video-studio-queue-/)
    // Two Jobs on one Port is the conflict the queue exists to serialize: the tooltip says so.
    assert.match(queue.reading.tooltip, /TTS busy: .*wait behind voice/)
  })
})

test('status bar reports are merged to at most one a second, and progress never repaints them', async () => {
  await withQueue(async (worker, dir) => {
    const updates = () => worker.host.callsOf('statusBar.update')
    await until(() => updates().length > 0, 'the activation reading')

    // Four real changes inside one second are one report, not four: the reading is merged.
    const baseline = updates().length
    const voice = await worker.request('queue.run', { dir, stage: 'voice' })
    if (!voice.ok || voice.state !== 'running') assert.fail('voice must start on a free Port')
    await worker.request('queue.finish', {
      jobId: voice.job.id,
      result: { state: 'blocked', reason: 'quota', unblockedBy: 'quota.resets_at<now' }
    })
    const lipSync = await worker.request('queue.run', { dir, stage: 'lip-sync' })
    if (!lipSync.ok || lipSync.state !== 'running') assert.fail('lip-sync must start on a free GPU Port')
    await worker.request('queue.finish', {
      jobId: lipSync.job.id,
      result: { state: 'failed', error: { kind: 'avatar-service-down', message: 'no free GPU slot' } }
    })
    // Nothing went out yet: the second since the last report has not passed.
    assert.equal(updates().length, baseline)

    // Exactly one report follows, and it carries the reading the queue ended on.
    await until(() => updates().length > baseline, 'the merged status bar report')
    assert.equal(updates().length, baseline + 1)
    const sent = updates()[baseline] as { text: string; tone: string; tooltip: string }
    assert.equal(sent.tone, 'danger')
    assert.equal(sent.text, '▸ TTS 0/1 · GPU 0/1')
    assert.match(sent.tooltip, /blocked: quota/)

    // A Job's progress is not the status bar's business (Spec §4.10 guard 3): fifty steps in a row
    // change the reading not at all, even after a full second to report.
    const record = await worker.request('queue.run', { dir, stage: 'lip-sync' })
    if (!record.ok || record.state !== 'running') assert.fail('lip-sync must start on a free GPU Port')
    // The Job's start is a reading change and lands on the next second; wait for it, so what follows
    // is measured against a settled reading rather than against a report that was already due.
    await until(() => updates().length > baseline + 1, 'the report the new Job causes')
    const beforeProgress = updates().length
    for (let done = 1; done <= 50; done += 1) {
      const answer = await worker.request('queue.progress', { jobId: record.job.id, done, total: 50 })
      if (!answer.ok) assert.fail(answer.error.message)
    }
    await new Promise((resolve) => setTimeout(resolve, 1100))
    assert.equal(updates().length, beforeProgress)
    // The Queue Tab can still show the percentage; only the status bar stays quiet.
    const queue = await worker.request('queue.get')
    assert.equal(queue.jobs.find((job) => job.id === record.job.id)?.progress?.done, 50)
  })
})

test('a queue of six Jobs still fits the status bar: the tooltip is cut to the host limit', async () => {
  const root = mkdtempSync(join(tmpdir(), 'video-studio-tooltip-'))
  const dirs = Array.from({ length: 6 }, (_, index) => {
    const dir = join(root, `ep-launch-vol-0${index + 1}`)
    mkdirSync(dir, { recursive: true })
    writeEpisode(dir)
    return dir
  })
  const worker = await mountWorker(main)
  try {
    // tts Port: one blocked Job releases the slot, then one running Job and one queued behind it.
    const voiceBlocked = await worker.request('queue.run', { dir: dirs[0], stage: 'voice' })
    if (!voiceBlocked.ok || voiceBlocked.state !== 'running') assert.fail('voice 01 must start on a free tts Port')
    const blocked = await worker.request('queue.finish', {
      jobId: voiceBlocked.job.id,
      result: { state: 'blocked', reason: 'human-review', unblockedBy: 'acceptance.approved' }
    })
    if (!blocked.ok) assert.fail(blocked.error.message)

    const voiceRunning = await worker.request('queue.run', { dir: dirs[1], stage: 'voice' })
    if (!voiceRunning.ok || voiceRunning.state !== 'running') assert.fail('voice 02 must start on a free tts Port')
    const voiceQueued = await worker.request('queue.run', { dir: dirs[2], stage: 'voice' })
    if (!voiceQueued.ok || voiceQueued.state !== 'queued') assert.fail('voice 03 must queue behind voice 02')

    // avatar-gpu Port: one failed Job releases the slot, then one running Job and one queued behind it.
    const gpuFailed = await worker.request('queue.run', { dir: dirs[3], stage: 'lip-sync' })
    if (!gpuFailed.ok || gpuFailed.state !== 'running') assert.fail('lip-sync 04 must start on a free GPU Port')
    const failed = await worker.request('queue.finish', {
      jobId: gpuFailed.job.id,
      result: { state: 'failed', error: { kind: 'avatar-service-down', message: 'no free GPU slot' } }
    })
    if (!failed.ok) assert.fail(failed.error.message)

    const gpuRunning = await worker.request('queue.run', { dir: dirs[4], stage: 'lip-sync' })
    if (!gpuRunning.ok || gpuRunning.state !== 'running') assert.fail('lip-sync 05 must start on a free GPU Port')
    const gpuQueued = await worker.request('queue.run', { dir: dirs[5], stage: 'lip-sync' })
    if (!gpuQueued.ok || gpuQueued.state !== 'queued') assert.fail('lip-sync 06 must queue behind lip-sync 05')

    const queue = await worker.request('queue.get')
    assert.equal(queue.jobs.length, 6)
    const tooltip = queue.reading.tooltip
    // Spec §4.10 guard 3: the three things a tooltip must carry survive a long queue.
    assert.match(tooltip, /blocked: human-review/)
    assert.match(tooltip, /TTS · voice · ep-launch-vol-02 running/)
    assert.match(tooltip, /TTS busy: .*wait behind voice/)
    assert.match(tooltip, /GPU busy: .*wait behind lip-sync/)
    // The host refuses a longer tooltip (Orca PLUGIN_STATUS_BAR_TOOLTIP_MAX_LENGTH), and a refused
    // statusBar.update leaves the status bar on the manifest's text: this is the whole defect.
    assert.ok(tooltip.length <= 256, `the tooltip is ${tooltip.length} UTF-16 code units; the host refuses more than 256`)
    // A shortened tooltip ends in an ellipsis, so it never reads as the whole reading.
    assert.ok(tooltip.endsWith('…'), 'a cut tooltip ends in an ellipsis')
  } finally {
    await worker.deactivate()
    rmSync(root, { recursive: true, force: true })
  }
})

test('a tooltip that fits the host is left whole, with no cut marker', async () => {
  const root = mkdtempSync(join(tmpdir(), 'video-studio-tooltip-'))
  const dirs = ['ep-launch-vol-01', 'ep-launch-vol-02'].map((name) => {
    const dir = join(root, name)
    mkdirSync(dir, { recursive: true })
    writeEpisode(dir)
    return dir
  })
  const worker = await mountWorker(main)
  try {
    // Only two Jobs on the tts Port: well under the host cap, so nothing is trimmed (Spec §4.10 guard 3).
    const first = await worker.request('queue.run', { dir: dirs[0], stage: 'voice' })
    if (!first.ok || first.state !== 'running') assert.fail('voice 01 must start on a free tts Port')
    const second = await worker.request('queue.run', { dir: dirs[1], stage: 'voice' })
    if (!second.ok || second.state !== 'queued') assert.fail('voice 02 must queue behind voice 01')

    const queue = await worker.request('queue.get')
    assert.equal(queue.jobs.length, 2)
    assert.ok(
      queue.reading.tooltip.length <= 256,
      `the tooltip is ${queue.reading.tooltip.length} UTF-16 code units; the host refuses more than 256`
    )
    assert.equal(queue.reading.tooltip.includes('…'), false)
    // The contention notice is still there (without locking its wording); `includes('…') === false` above guards against cutting.
    assert.match(queue.reading.tooltip, /TTS busy: .*wait behind voice/)
  } finally {
    await worker.deactivate()
    rmSync(root, { recursive: true, force: true })
  }
})
