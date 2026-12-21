// T8 at the worker seam: what Orca can observe of this plugin's worker through
// `mountWorker`, which calls the default-exported activate(orca) exactly as Orca does.
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import * as main from './worker'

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

test('deactivate() is re-entrant', async () => {
  const worker = await mountWorker(main)
  await worker.deactivate()
  // Orca may stop a worker it already stopped; the module's own hook must not throw.
  main.deactivate()
  main.deactivate()
})

