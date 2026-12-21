// T8 at the worker seam: what Orca can observe of this plugin's worker through
// `mountWorker`, which calls the default-exported activate(orca) exactly as Orca does.
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import * as main from './worker'

/** The status bar item the manifest declares and the worker keeps current. */
const STATUS_BAR_ID = 'queue'

test('activate() answers the status bar with a legal idle reading', async () => {
  const worker = await mountWorker(main)

  const updates = worker.host.callsOf('statusBar.update')
  assert.equal(updates.length, 1)
  assert.deepEqual(updates[0], {
    id: STATUS_BAR_ID,
    text: 'Video Studio · Idle',
    icon: 'layers',
    tone: 'neutral',
    tooltip: 'Video Studio · no Episodes yet'
  })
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

test('deactivate() is re-entrant', async () => {
  const worker = await mountWorker(main)
  await worker.deactivate()
  // Orca may stop a worker it already stopped; the module's own hook must not throw.
  main.deactivate()
  main.deactivate()
})

