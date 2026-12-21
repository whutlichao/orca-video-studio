// The plugin's worker. Orca transpiles src/ as written, so there is no build step; a save
// restarts the worker and drops its memory, so anything that must outlast a restart lives in
// storage. At M0 the worker owns no Episode data: it keeps the status bar item current and
// answers the console's liveness question.
import type { OrcaWorkerApi } from 'orca/worker'
import { migrateEpisode, readEpisode, writeEpisode } from './descriptor.ts'

/** The item the manifest contributes in `contributes.statusBarItems[0].id`. */
const STATUS_BAR_ITEM = 'queue'
/** Counts worker starts in the plugin's own storage; ADR-0002: no publisher in the key. */
const ACTIVATION_COUNT = 'lifecycle.activationCount'

/** Resolves with the number this start wrote, so `status.get` never reads a half-written count. */
let activation: Promise<number> = Promise.resolve(0)

/** Storage is a JSON bag: an older build or a hand edit may hold anything, so decode at the read. */
function decodeActivationCount(stored: unknown): number {
  return typeof stored === 'number' ? stored : 0
}

function countActivation(orca: OrcaWorkerApi): Promise<number> {
  return (async () => {
    const next = decodeActivationCount(await orca.storage.get(ACTIVATION_COUNT)) + 1
    await orca.storage.set(ACTIVATION_COUNT, next)
    return next
  })()
}

/** One update on start: the idle reading, so a person can tell the worker runs. */
async function showIdleReading(orca: OrcaWorkerApi): Promise<void> {
  try {
    await orca.host.call('statusBar.update', {
      id: STATUS_BAR_ITEM,
      text: 'Video Studio · Idle',
      icon: 'layers',
      tone: 'neutral',
      tooltip: 'Video Studio · no Episodes yet'
    })
  } catch (error: unknown) {
    // The status bar exists only in the desktop app; a host without one must not fail the worker.
    orca.log(`status bar unavailable: ${String(error)}`)
  }
}

export default function activate(orca: OrcaWorkerApi): void {
  activation = countActivation(orca)
  void showIdleReading(orca)

  orca.panels.handle('status.get', async () => ({ activationCount: await activation }))
  // Episodes are only ever reached through their descriptor (ADR-0003); these three are that door.
  orca.panels.handle('descriptor.read', async ({ dir }) => readEpisode(dir))
  orca.panels.handle('descriptor.write', async ({ dir, descriptor }) => writeEpisode(dir, descriptor))
  orca.panels.handle('descriptor.migrate', async ({ dir }) => migrateEpisode(dir))
}

export function deactivate(): void {
  // Nothing long-lived is owned yet: Orca drops this worker's handlers, and the activation
  // count has already landed in storage. Timers, sockets and subscriptions land here.
  activation = Promise.resolve(0)
}
