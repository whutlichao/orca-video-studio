// The plugin's worker. Orca transpiles src/ as written, so there is no build step; a save
// restarts the worker and drops its memory, so anything that must outlast a restart lives in
// storage. At M0 the worker owns no Episode data: it keeps the status bar item current, remembers
// which console Tab a person left open, and answers the console's liveness question.
import type { OrcaWorkerApi } from 'orca/worker'
import { adoptEpisode, claimArtifacts } from './adopt.ts'
import { readAcceptance, recordAcceptance, signReviewItem } from './acceptance.ts'
import { migrateEpisode, readEpisode, writeEpisode } from './descriptor.ts'
import { correctIndex, listIndex, scanIndex } from './index.ts'
import {
  createMcpServer,
  DEFAULT_MCP_HOST,
  DEFAULT_MCP_PORT,
  type McpServer,
  type McpServerStatus
} from './mcp-server.ts'
import { planPort, probePort, runPort, startRunner } from './ports.ts'
import type { ConsoleTab } from './protocol.ts'
import { createQueue, type Queue } from './queue.ts'
import {
  planMedia,
  readMediaChunk,
  readReviewFolder,
  rerenderShots,
  type MediaScope,
  type ReviewDocument
} from './review-editor.ts'
import { cancelRunner, pollRunner, recoverRunner } from './runner.ts'
import { stageFinish, stagePlan, stageRecover, stageRun, stageStatus } from './stages.ts'

/** The item the manifest contributes in `contributes.statusBarItems[0].id`. */
const STATUS_BAR_ITEM = 'queue'
/** The command the manifest binds to that item, run when a person presses it. */
const QUEUE_FOCUS_COMMAND = 'video-studio.queue.focus'
/** Counts worker starts in the plugin's own storage; ADR-0002: no publisher in the key. */
const ACTIVATION_COUNT = 'lifecycle.activationCount'
/** The console Tab a person left open; ADR-0002: no publisher in the key either. */
const CONSOLE_TAB = 'console.tab'
/** The Tabs the console draws, in its order; `console.tab.get` answers the first when in doubt. */
const CONSOLE_TABS: readonly ConsoleTab[] = ['episodes', 'pipeline', 'queue', 'acceptance', 'settings']

/** Resolves with the number this start wrote, so `status.get` never reads a half-written count. */
let activation: Promise<number> = Promise.resolve(0)

/**
 * This start's queue, or `null` before the first `activate`. A queue belongs to one worker start:
 * it owns which Jobs this process may claim, so a restart's queue must not inherit the old claims.
 */
let queue: Queue | null = null

/** This start's MCP HTTP server (Spec §4.6.3), bound on 127.0.0.1:4739 unless overridden. */
let mcpServer: McpServer | null = null
let mcpStatus: Promise<McpServerStatus> = Promise.resolve({
  state: 'stopped',
  host: DEFAULT_MCP_HOST,
  port: DEFAULT_MCP_PORT
})

function resolveMcpPort(): number {
  const raw = process.env['ORCA_VIDEO_STUDIO_MCP_PORT']
  if (!raw) return DEFAULT_MCP_PORT
  const parsed = Number.parseInt(raw, 10)
  return Number.isInteger(parsed) && parsed >= 0 && parsed <= 65535 ? parsed : DEFAULT_MCP_PORT
}

/** Storage is a JSON bag: an older build or a hand edit may hold anything, so decode at the read. */
function decodeActivationCount(stored: unknown): number {
  return typeof stored === 'number' ? stored : 0
}

function isConsoleTab(value: unknown): value is ConsoleTab {
  return typeof value === 'string' && (CONSOLE_TABS as readonly string[]).includes(value)
}

/** Same bag, same rule: a name this build does not draw puts the console back on its first Tab. */
function decodeConsoleTab(stored: unknown): ConsoleTab {
  return isConsoleTab(stored) ? stored : CONSOLE_TABS[0]
}

/** Shaped like Orca's host errors, so a panel reads `invalid_params` rather than `action_failed`. */
function invalidParams(message: string): Error {
  return Object.assign(new Error(message), { code: 'invalid_params' })
}

function countActivation(orca: OrcaWorkerApi): Promise<number> {
  return (async () => {
    const next = decodeActivationCount(await orca.storage.get(ACTIVATION_COUNT)) + 1
    await orca.storage.set(ACTIVATION_COUNT, next)
    return next
  })()
}

/**
 * The status bar item's reading, sent once on activation and then only when the queue's reading
 * changes (the queue owns that guard; Spec §4.10 guard 3). A host with no status bar — anything but
 * the desktop app — must not fail the worker, so a refusal is logged and the worker carries on.
 */
function reportReading(orca: OrcaWorkerApi): void {
  if (queue === null) return
  // `publish` already swallows a host without a status bar; reaching this catch means the reading
  // itself could not be assembled, which is worth a log rather than a silent absence.
  void queue.publish().catch((error: unknown) => {
    orca.log(`status bar reading failed: ${String(error)}`)
  })
}

async function reportMcpProblem(orca: OrcaWorkerApi, status: McpServerStatus): Promise<void> {
  if (status.state === 'conflict') {
    const { port, pid, command, hint } = status.error
    // Exposure 1/3: plugin logs via console.error.
    console.error(
      `[video-studio] port_conflict on ${port}: pid=${pid ?? 'unknown'} command=${command ?? 'unknown'} hint=${hint}`
    )
    // Exposure 2/3: Settings Tab banner via pushed mcp.status event (and pulled on open).
    orca.panels.post('mcp.status', status)
    // Exposure 3/3: status bar danger tone + tooltip.
    const owner = pid !== null ? `PID ${pid}${command ? ` (${command})` : ''}` : command ?? 'unknown'
    try {
      await orca.host.call('statusBar.update', {
        id: STATUS_BAR_ITEM,
        text: `Video Studio · Port ${port} conflict`,
        tone: 'danger',
        tooltip: `port_conflict on ${port} · ${owner}\n${hint}`
      })
    } catch (error: unknown) {
      orca.log(`status bar unavailable: ${String(error)}`)
    }
    return
  }
  if (status.state === 'error') {
    console.error(`[video-studio] mcp listen error on ${status.port}: ${status.error.code} ${status.error.message}`)
    orca.panels.post('mcp.status', status)
  }
}

/**
 * The status bar item's `command` (orca-plugin.json, Spec §4.10): one press lands the console on
 * Queue. An open console hears `console.tab` and takes focus; a closed one opens on Queue because
 * the Tab is remembered too. A worker has no call that opens its own panel, so a press while the
 * console is closed cannot raise it — the next open is where the Queue Tab then lands.
 */
async function focusQueue(orca: OrcaWorkerApi): Promise<void> {
  await orca.storage.set(CONSOLE_TAB, 'queue')
  orca.panels.post('console.tab', { tab: 'queue', focus: true })
}

export default function activate(orca: OrcaWorkerApi): void {
  activation = countActivation(orca)
  queue = createQueue(orca, STATUS_BAR_ITEM)
  reportReading(orca)

  const mcpPort = resolveMcpPort()
  const server = createMcpServer({ host: DEFAULT_MCP_HOST, port: mcpPort })
  mcpServer = server
  mcpStatus = server.start().then(async (status) => {
    await reportMcpProblem(orca, status)
    return status
  })

  orca.commands.register(QUEUE_FOCUS_COMMAND, () => focusQueue(orca))

  orca.panels.handle('status.get', async () => ({ activationCount: await activation }))
  orca.panels.handle('mcp.status', async () => await mcpStatus)
  // The Tab survives a worker restart in storage, so the console asks for it on every open.
  orca.panels.handle('console.tab.get', async () => ({
    tab: decodeConsoleTab(await orca.storage.get(CONSOLE_TAB))
  }))
  orca.panels.handle('console.tab.set', async ({ tab }) => {
    if (!isConsoleTab(tab)) throw invalidParams(`unknown console Tab: ${String(tab)}`)
    await orca.storage.set(CONSOLE_TAB, tab)
    return { tab }
  })
  // Episodes are only ever reached through their descriptor (ADR-0003); these three are that door.
  orca.panels.handle('descriptor.read', async ({ dir }) => readEpisode(dir))
  orca.panels.handle('descriptor.write', async ({ dir, descriptor }) => writeEpisode(dir, descriptor))
  orca.panels.handle('descriptor.migrate', async ({ dir }) => migrateEpisode(dir))
  // ADR-0011: the first look at folders that predate this plugin is a read. The index is kept in
  // this plugin's storage, and a person's correction is kept beside it, ahead of the heuristic.
  orca.panels.handle('index.scan', async ({ root }) => scanIndex(orca.storage, root))
  orca.panels.handle('index.list', async () => listIndex(orca.storage))
  orca.panels.handle('index.correct', async ({ slug, kind }) => correctIndex(orca.storage, slug, kind))
  // The Stage table (Spec §4.2). Reading it and planning cost no write, so the Pipeline Tab can ask
  // for status on every open; a run, its answer and a restart's recovery are where it writes.
  orca.panels.handle('stage.status', async ({ dir }) => stageStatus(dir))
  orca.panels.handle('stage.plan', async ({ dir, stage, force }) => stagePlan(dir, { stage, force }))
  orca.panels.handle('stage.run', async ({ dir, stage, force, runnerId }) =>
    stageRun(dir, { stage, force, runnerId })
  )
  orca.panels.handle('stage.finish', async ({ dir, stage, stageRunId, result }) =>
    stageFinish(dir, { stage, stageRunId, result })
  )
  orca.panels.handle('stage.recover', async ({ dir, stage, runnerRecovers }) =>
    stageRecover(dir, { stage, runnerRecovers })
  )
  // Spec §4.8.2: one Episode at a time, chosen by a person. The index's first look at `projects/`
  // stays a read (ADR-0011), so this is the only request that brings an existing folder into the
  // plugin's layout, and it is never called for the whole root.
  orca.panels.handle('episode.adopt', async ({ dir, preset, slug, title, paths }) =>
    adoptEpisode({ dir, preset, slug, title, paths })
  )
  // 认账 is a separate act with its own destructive default: `dryRun` unless a caller says false.
  orca.panels.handle('episode.claimArtifacts', async ({ dir, dryRun }) => claimArtifacts({ dir, dryRun }))
  // The eight Ports and the Runners under them (Spec §4.3). A Port answers three questions about one
  // kind of work whatever Provider is bound to it; a Runner owns a Job from start to the exit it can
  // still observe. Nothing here knows an engine's name: the Job carries the command line.
  orca.panels.handle('port.probe', async ({ dir, port, providers }) => probePort({ dir, port, providers }))
  orca.panels.handle('port.plan', async ({ dir, port, version, providers }) =>
    planPort({ dir, port, version, providers })
  )
  orca.panels.handle('port.run', async (input) => runPort(input))
  orca.panels.handle('runner.start', async (input) => startRunner(input))
  orca.panels.handle('runner.poll', async ({ handle, waitCapMs }) => pollRunner(handle, waitCapMs))
  orca.panels.handle('runner.cancel', async ({ handle }) => {
    await cancelRunner(handle)
    return { ok: true } as const
  })
  orca.panels.handle('runner.recover', async ({ handle }) => ({ handle: await recoverRunner(handle) }))

  orca.panels.handle('queue.get', async () => currentQueue().get())
  orca.panels.handle('queue.run', async ({ dir, stage, force, runnerId }) =>
    currentQueue().run({ dir, stage, force, runnerId })
  )
  orca.panels.handle('queue.finish', async ({ jobId, result }) => currentQueue().finish({ jobId, result }))
  orca.panels.handle('queue.progress', async ({ jobId, done, total }) =>
    currentQueue().progress({ jobId, done, total })
  )
  orca.panels.handle('queue.recover', async ({ jobId }) => currentQueue().recover({ jobId }))
  orca.panels.handle('queue.cancel', async ({ jobId }) => currentQueue().cancel({ jobId }))

  // The dual-track Acceptance (Spec §4.10, T5): judged from the Episode's own reading document
  // against the Preset's `gates/` file, and signed into this plugin's storage. Reading costs no
  // write; rerunning records the conclusion; signing is the person's half and nothing else's.
  // A panel's `plugin.request('acceptance.get')` arrives as `null`, not as `{}`: the console names
  // no folder, so the worker answers for the one the index remembers.
  orca.panels.handle('acceptance.get', async (input) => readAcceptance(input?.dir, orca.storage))
  orca.panels.handle('acceptance.judge', async (input) => recordAcceptance(input?.dir, orca.storage))
  orca.panels.handle('acceptance.sign', async (input) =>
    signReviewItem(input?.dir, input?.item ?? '', input?.signed === true, orca.storage)
  )

  // The native review desk (Spec §4.9.1, M2-2): the Media Bridge carries bytes, the review folder is
  // read and never written, and a Rerender names only the Shots its Notes touch.
  orca.panels.handle('media.meta', async ({ dir, review, target }) =>
    planMedia(await reviewScope(orca, dir, review), target)
  )
  orca.panels.handle('media.chunk', async ({ dir, review, target, index }) =>
    readMediaChunk(await reviewScope(orca, dir, review), target, index)
  )
  orca.panels.handle('review.picture', async (input) =>
    readReviewFolder(await reviewScope(orca, input?.dir, input?.review ?? null))
  )
  orca.panels.handle('review.rerender', async ({ dir, review, document, notes, neighbors }) => {
    const doc: ReviewDocument =
      typeof document === 'object' && document !== null && !Array.isArray(document) ? document : {}
    return rerenderShots(await reviewScope(orca, dir, review), doc, { notes, neighbors })
  })
}

/** The queue this worker start owns; a request before `activate` is a bug, not a queue. */
function currentQueue(): Queue {
  if (queue === null) throw new Error('the queue is used before activate()')
  return queue
}

export function deactivate(): Promise<void> {
  // The queue owns this start's claims and its status bar timer: both end with the worker. What it
  // stored stays, so the next start picks those Jobs up instead of starting over.
  queue?.close()
  queue = null
  activation = Promise.resolve(0)
  const server = mcpServer
  mcpServer = null
  mcpStatus = Promise.resolve({ state: 'stopped', host: DEFAULT_MCP_HOST, port: resolveMcpPort() })
  return server ? server.stop() : Promise.resolve()
}

/**
 * Where a media or review request resolves against: the Episode folder a test names, else the
 * focused workspace, whose path is the only absolute path this module ever learns (ADR-0007).
 */
async function reviewScope(
  orca: OrcaWorkerApi,
  dir?: string,
  review?: string | null
): Promise<MediaScope> {
  const root = dir ?? (await focusedWorkspacePath(orca))
  return { root, reviewFolder: typeof review === 'string' && review !== '' ? review : null }
}

async function focusedWorkspacePath(orca: OrcaWorkerApi): Promise<string | null> {
  const context = await orca.host.call('workspace.readContext', undefined)
  if (context?.workspaceId === undefined) return null
  const listed = await orca.host.call('workspace.list', { includeStatus: false })
  return listed.workspaces.find((entry) => entry.id === context.workspaceId)?.path ?? null
}
