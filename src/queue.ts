// The machine-level serial queue (Spec §4.10 guard 1 and guard 2) and the reading the status bar
// draws from it (guard 3). Only the two Ports that stand in front of an external shared resource —
// `tts` and `avatar-gpu` — are serialized here: a second Job on one of them would bill a second
// GPU at the same time, so a run request that arrives while the Port is busy waits instead of
// starting. The other seven Ports are not machine-level and run on their own.
//
// The queue lives in this plugin's own storage (`storage:own`), under keys that name the queue and
// never a publisher (ADR-0002), so a disabled-and-re-enabled plugin picks its Jobs up where the
// last worker left them. A Job recorded `running` that the worker in this process did not start is
// a run it cannot claim (Spec §4.2.3 rule 3): the Port refuses every new request with
// `unrecovered-run` until a person recovers or cancels it, and no path re-enqueues it by side effect.
import { createHash } from 'node:crypto'
import { basename } from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'
import type { JsonValue, StorageApi } from 'orca/host'
import { stageFinish, stageRun } from './stages.ts'
import type { StageName, StageOutcome, StageRefusalCode } from './stages.ts'

/** The two Ports whose Jobs share an external resource; nothing else is serialized. */
export const QUEUE_PORTS = ['tts', 'avatar-gpu'] as const

export type QueuePort = (typeof QUEUE_PORTS)[number]

/** The Stage each machine-level Port carries (Spec §4.3.2): the two are 1:1, by contract. */
const PORT_STAGE: Record<QueuePort, StageName> = { tts: 'voice', 'avatar-gpu': 'lip-sync' }

/** What the status bar calls a Port. The Ports' own names are the kernel's; these are the label. */
const PORT_LABEL: Record<QueuePort, string> = { tts: 'TTS', 'avatar-gpu': 'GPU' }

/** The Port a Stage runs on, or `null` when it is not one of the two machine-level Ports. */
function portFor(stage: StageName): QueuePort | null {
  for (const port of QUEUE_PORTS) if (PORT_STAGE[port] === stage) return port
  return null
}

/** What a Job is doing now. `blocked` and `failed` wait for a person: nothing moves them on its own. */
export type QueueJobState = 'queued' | 'running' | 'blocked' | 'failed'

/** What a person may do with one Job. `recover` is offered only for a run nobody can claim. */
export type QueueAction = 'recover' | 'cancel'

/** One Job as the Queue Tab draws it. `ahead` is how many Jobs its Port must clear first. */
export type QueueJobView = {
  id: string
  port: QueuePort
  stage: StageName
  episode: string
  dir: string
  state: QueueJobState
  requestedAt: string
  startedAt?: string
  blockedReason?: string
  error?: { kind: string; message: string }
  progress?: { done: number; total: number }
  ahead?: number
  actions: QueueAction[]
}

/** One Port's slot: what runs on it, what waits, and whether its run can still be claimed. */
export type QueuePortView = {
  port: QueuePort
  running: QueueJobView | null
  waiting: number
  unrecovered: boolean
}

export type QueueTone = 'neutral' | 'accent' | 'warning' | 'danger'

/** What the status bar says: the reading, the tone Spec §4.10 maps it to, and its tooltip. */
export type QueueReading = { text: string; tone: QueueTone; tooltip: string }

/** Everything the Queue Tab reads in one answer. */
export type QueueAnswer = {
  ok: true
  ports: QueuePortView[]
  jobs: QueueJobView[]
  reading: QueueReading
}

/** A queue refusal speaks the Stage machine's vocabulary, plus the two the queue adds. */
export type QueueRefusalCode = StageRefusalCode | 'port-not-serialized' | 'job-unknown'

export type QueueRefusal = { code: QueueRefusalCode; message: string }

export type QueueRunAnswer =
  | {
      ok: true
      state: 'running'
      job: QueueJobView
      stageRunId: string
      fingerprint: string
      startedAt: string
    }
  | { ok: true; state: 'queued'; job: QueueJobView; ahead: number }
  | { ok: true; state: 'noop'; fingerprint: string; runId: string }
  | { ok: false; error: QueueRefusal }

export type QueueFinishAnswer =
  | {
      ok: true
      state: 'succeeded' | 'blocked' | 'failed' | 'skipped'
      job: QueueJobView | null
      started: QueueJobView | null
    }
  | { ok: false; error: QueueRefusal }

export type QueueProgressAnswer = { ok: true; job: QueueJobView } | { ok: false; error: QueueRefusal }

export type QueueRecoverAnswer =
  | { ok: true; state: 'observing' | 'nothing-to-recover'; job: QueueJobView | null }
  | { ok: false; error: QueueRefusal }

export type QueueCancelAnswer =
  | { ok: true; state: 'cancelled' | 'nothing-to-cancel'; started: QueueJobView | null }
  | { ok: false; error: QueueRefusal }

/** The queue's verbs, as src/worker.ts answers them; one object per worker start. */
export type Queue = {
  get(): Promise<QueueAnswer>
  run(input: { dir: string; stage: StageName; force?: boolean; runnerId?: string }): Promise<QueueRunAnswer>
  finish(input: { jobId: string; result: StageOutcome }): Promise<QueueFinishAnswer>
  progress(input: { jobId: string; done: number; total: number }): Promise<QueueProgressAnswer>
  recover(input: { jobId: string }): Promise<QueueRecoverAnswer>
  cancel(input: { jobId: string }): Promise<QueueCancelAnswer>
  /** Sends the current reading to the status bar, through the same guard every change goes through. */
  publish(): Promise<void>
  close(): void
}

  /** The one key this queue owns: no publisher in it (ADR-0002), and Jobs only, no Episode data. */
const QUEUE_KEY = 'queue.jobs'

/**
 * Spec §4.10 guard 3: the status bar is merged to at most one report a second. A reading change
 * inside that second is held and sent when it is up, so a burst costs one report and never four.
 */
const STATUS_INTERVAL_MS = 1000

/** Storage is a JSON bag written by an older build or a hand: every field is checked at the read. */
type StoredJob = {
  id: string
  port: QueuePort
  stage: StageName
  dir: string
  episode: string
  state: QueueJobState
  requestedAt: string
  startedAt?: string
  runnerId?: string
  blockedReason?: string
  error?: { kind: string; message: string }
  progress?: { done: number; total: number }
}

const JOB_STATES: readonly QueueJobState[] = ['queued', 'running', 'blocked', 'failed']

function isPort(value: unknown): value is QueuePort {
  return typeof value === 'string' && (QUEUE_PORTS as readonly string[]).includes(value)
}

function isStage(value: unknown): value is StageName {
  return typeof value === 'string' && Object.values(PORT_STAGE).includes(value as StageName)
}

function isJobState(value: unknown): value is QueueJobState {
  return typeof value === 'string' && (JOB_STATES as readonly string[]).includes(value)
}

/** A non-empty string, or absent; anything else would land in the view as a lie about a field. */
function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined
}

function decodeJob(stored: unknown): StoredJob | null {
  if (typeof stored !== 'object' || stored === null) return null
  const job = stored as Record<string, unknown>
  const id = optionalString(job.id)
  const dir = optionalString(job.dir)
  const requestedAt = optionalString(job.requestedAt)
  if (id === undefined || dir === undefined || requestedAt === undefined) return null
  if (!isPort(job.port) || !isStage(job.stage) || !isJobState(job.state)) return null
  const decoded: StoredJob = {
    id,
    port: job.port,
    stage: job.stage,
    dir,
    episode: optionalString(job.episode) ?? basename(dir),
    state: job.state,
    requestedAt
  }
  const startedAt = optionalString(job.startedAt)
  if (startedAt !== undefined) decoded.startedAt = startedAt
  const runnerId = optionalString(job.runnerId)
  if (runnerId !== undefined) decoded.runnerId = runnerId
  const blockedReason = optionalString(job.blockedReason)
  if (blockedReason !== undefined) decoded.blockedReason = blockedReason
  const error = job.error as { kind?: unknown; message?: unknown } | null | undefined
  if (typeof error === 'object' && error !== null) {
    const kind = optionalString(error.kind)
    if (kind !== undefined) decoded.error = { kind, message: optionalString(error.message) ?? '' }
  }
  const progress = job.progress as { done?: unknown; total?: unknown } | null | undefined
  if (typeof progress === 'object' && progress !== null) {
    const { done, total } = progress
    if (typeof done === 'number' && typeof total === 'number') decoded.progress = { done, total }
  }
  return decoded
}

function encodeJob(job: StoredJob): JsonValue {
  const encoded: Record<string, JsonValue> = {
    id: job.id,
    port: job.port,
    stage: job.stage,
    dir: job.dir,
    episode: job.episode,
    state: job.state,
    requestedAt: job.requestedAt
  }
  if (job.startedAt !== undefined) encoded.startedAt = job.startedAt
  if (job.runnerId !== undefined) encoded.runnerId = job.runnerId
  if (job.blockedReason !== undefined) encoded.blockedReason = job.blockedReason
  if (job.error !== undefined) encoded.error = job.error
  if (job.progress !== undefined) encoded.progress = job.progress
  return encoded
}

async function loadJobs(storage: StorageApi): Promise<StoredJob[]> {
  const stored = await storage.get(QUEUE_KEY)
  if (!Array.isArray(stored)) return []
  const jobs: StoredJob[] = []
  for (const entry of stored) {
    const job = decodeJob(entry)
    if (job !== null) jobs.push(job)
  }
  return jobs
}

async function saveJobs(storage: StorageApi, jobs: readonly StoredJob[]): Promise<void> {
  await storage.set(
    QUEUE_KEY,
    jobs.map((job) => encodeJob(job))
  )
}

/** A queued Job's id: what it is and when it was asked for, so two requests never collide. */
function queuedJobId(job: { dir: string; stage: StageName; requestedAt: string }, existing: number): string {
  const digest = createHash('sha256')
    .update([job.dir, job.stage, job.requestedAt, String(existing)].join('\u0000'), 'utf8')
    .digest('hex')
  return `job-${digest.slice(0, 12)}`
}

/** How many Jobs a Port must settle before `job` starts; the running one is always ahead of it. */
function jobsAhead(jobs: readonly StoredJob[], job: StoredJob): number {
  const samePort = jobs.filter((other) => other.port === job.port)
  const others = samePort.slice(0, samePort.findIndex((other) => other.id === job.id))
  return others.filter((other) => other.state === 'running' || other.state === 'queued').length
}

/** What a person may do with `job`. A run nobody can claim offers exactly recover and cancel. */
function actionsFor(job: StoredJob, unrecovered: readonly QueuePort[]): QueueAction[] {
  return job.state === 'running' && unrecovered.includes(job.port) ? ['recover', 'cancel'] : ['cancel']
}

function viewOf(jobs: readonly StoredJob[], job: StoredJob, unrecovered: readonly QueuePort[]): QueueJobView {
  const view: QueueJobView = {
    id: job.id,
    port: job.port,
    stage: job.stage,
    episode: job.episode,
    dir: job.dir,
    state: job.state,
    requestedAt: job.requestedAt,
    actions: actionsFor(job, unrecovered)
  }
  if (job.startedAt !== undefined) view.startedAt = job.startedAt
  if (job.blockedReason !== undefined) view.blockedReason = job.blockedReason
  if (job.error !== undefined) view.error = job.error
  if (job.progress !== undefined) view.progress = job.progress
  if (job.state === 'queued') view.ahead = jobsAhead(jobs, job)
  return view
}

/** `▸ TTS 1/3 · GPU 0/1`: the running Jobs against every Job each Port holds, in Port order. */
function countersOf(jobs: readonly StoredJob[]): string {
  return QUEUE_PORTS.map((port) => {
    const portJobs = jobs.filter((job) => job.port === port)
    const running = portJobs.filter((job) => job.state === 'running')
    return `${PORT_LABEL[port]} ${running.length}/${portJobs.length}`
  }).join(' · ')
}

/**
 * The tone Spec §4.10 maps the queue onto. Danger outranks warning, and warning outranks a Job
 * merely running: the worst thing in the queue is what a person has to look at first.
 */
function toneOf(jobs: readonly StoredJob[], unrecovered: readonly QueuePort[]): QueueTone {
  if (unrecovered.length > 0 || jobs.some((job) => job.state === 'failed')) return 'danger'
  if (jobs.some((job) => job.state === 'blocked')) return 'warning'
  if (jobs.some((job) => job.state === 'running')) return 'accent'
  return 'neutral'
}

/** One line per Job: what it is, what it is doing, and why it is not moving. */
function jobLine(jobs: readonly StoredJob[], job: StoredJob): string {
  const label = `${PORT_LABEL[job.port]} · ${job.stage} · ${job.episode}`
  switch (job.state) {
    case 'running':
      return `${label} running`
    case 'queued':
      return `${label} queued, ${jobsAhead(jobs, job)} ahead`
    case 'blocked':
      return `${label} blocked: ${job.blockedReason ?? 'a person is needed'}`
    case 'failed':
      return `${label} failed: ${job.error?.kind ?? 'error'}`
  }
}

/**
 * The host refuses a tooltip past this many UTF-16 code units (Orca's own
 * `PLUGIN_STATUS_BAR_TOOLTIP_MAX_LENGTH`), and a refused `statusBar.update` leaves the status bar
 * on the manifest's text: a queue too long to say in full must cost detail, never the reading.
 */
const TOOLTIP_MAX_LENGTH = 256

/** What a shortened tooltip ends in: one code unit, so the budget buys names rather than dots. */
const TOOLTIP_CUT = '…'

/**
 * What a tooltip must carry (Spec §4.10 guard 3): the active Job's name, the reason a Job is
 * blocked, and — when a Port holds two Jobs at once — the contention that is the whole point of
 * serializing it. An unclaimable run says what to do rather than only that something is wrong.
 *
 * Orca rejects `statusBar.update` past 256 UTF-16 code units (`PLUGIN_STATUS_BAR_TOOLTIP_MAX_LENGTH`),
 * leaving the status bar on the manifest's text. When the full reading would exceed that limit,
 * this degrades to `shortenedOf` instead of sending a tooltip the host will refuse.
 */
function tooltipOf(jobs: readonly StoredJob[], unrecovered: readonly QueuePort[]): string {
  const segments = jobs.map((job) => jobLine(jobs, job))
  if (jobs.some((job) => job.state === 'failed' && job.error?.kind === 'missing-input')) {
    segments.push('a declared input is not on disk; nothing is waiting for the GPU')
  }
  for (const port of QUEUE_PORTS) {
    const live = jobs.filter((job) => job.port === port)
    const active = live.filter((job) => job.state === 'running')
    const behind = live.filter((job) => job.state === 'queued')
    if (active.length === 0 || behind.length === 0) continue
    const waiting = behind.map((job) => `${job.stage} · ${job.episode}`).join(', ')
    segments.push(`${PORT_LABEL[port]} busy: ${waiting} wait behind ${active[0].stage} · ${active[0].episode}`)
  }
  for (const port of unrecovered) {
    segments.push(
      `${PORT_LABEL[port]} has a run this restart cannot claim: recover or cancel it before running anything else there`
    )
  }
  const whole = segments.join('\n')
  return whole.length <= TOOLTIP_MAX_LENGTH ? whole : shortenedOf(jobs, unrecovered)
}

/** `text` cut to `max` UTF-16 code units on a code point boundary, and marked as cut. */
function clipped(text: string, max: number): string {
  if (text.length <= max) return text
  let cut = ''
  for (const point of text) {
    if (cut.length + point.length > max - TOOLTIP_CUT.length) break
    cut += point
  }
  return cut + TOOLTIP_CUT
}

/**
 * The tooltip for a queue too long to say all of: the classes guard 3 asks a tooltip to carry, in
 * the order a person acts on them — the reason a Job waits, the Job holding a Port, then the
 * contention that is the point of serializing it. Every line keeps its front when it is cut, so
 * the reason and the contention always read; the Episode name is what a cut costs, and the Queue
 * Tab has it in full. The last line says the reading was shortened.
 */
function shortenedOf(jobs: readonly StoredJob[], unrecovered: readonly QueuePort[]): string {
  const lines: string[] = []
  // A reason first: the tone alone says "warning", only the reason says what unblocks it.
  for (const state of ['blocked', 'failed'] as const) {
    const waiting = jobs.filter((job) => job.state === state)
    if (waiting.length === 0) continue
    const why = state === 'blocked' ? waiting[0].blockedReason ?? 'a person is needed' : waiting[0].error?.kind ?? 'error'
    const rest = waiting.length > 1 ? ` (+${waiting.length - 1})` : ''
    lines.push(`${state}: ${why}${rest}`)
  }
  // Then the Jobs holding a Port: at most one per Port, so this cannot grow past two lines.
  for (const job of jobs) {
    if (job.state === 'running') lines.push(`${PORT_LABEL[job.port]} · ${job.stage} · ${job.episode} running`)
  }
  // Then the contention a busy Port is: how many wait on it, and behind what.
  for (const port of QUEUE_PORTS) {
    const live = jobs.filter((job) => job.port === port)
    const active = live.find((job) => job.state === 'running')
    const waiting = live.filter((job) => job.state === 'queued').length
    if (active === undefined || waiting === 0) continue
    lines.push(`${PORT_LABEL[port]} busy: ${waiting} wait behind ${active.stage} · ${active.episode}`)
  }
  // Same sentence as the full reading, instruction first: a cut line keeps its front.
  for (const port of unrecovered) lines.push(`${PORT_LABEL[port]}: recover or cancel the run this restart cannot claim`)

  const share = Math.floor((TOOLTIP_MAX_LENGTH - lines.length - TOOLTIP_CUT.length) / Math.max(1, lines.length))
  return [...lines.map((line) => clipped(line, share)), TOOLTIP_CUT].join('\n')
}

/** The reading Spec §4.10 guard 3 asks for: `▸ TTS 1/3 · GPU 0/1`, or a plain idle state. */
function readingOf(jobs: readonly StoredJob[], unrecovered: readonly QueuePort[]): QueueReading {
  if (jobs.length === 0) {
    return {
      text: 'Video Studio · Idle',
      tone: 'neutral',
      tooltip: 'Video Studio · no Job is running or queued'
    }
  }
  return {
    text: `▸ ${countersOf(jobs)}`,
    tone: toneOf(jobs, unrecovered),
    tooltip: tooltipOf(jobs, unrecovered)
  }
}

/** One queue per worker start: it owns this process's claims and the status bar reading's guard. */
export function createQueue(orca: OrcaWorkerApi, itemId: string): Queue {
  /** Jobs this process started or re-claimed; a stored `running` Job outside this set is unclaimable. */
  const claimed = new Set<string>()
  const storage = orca.storage
  /** The reading last sent to the status bar, so an unchanged reading is never sent twice. */
  let lastSent: string | null = null
  /** When it went out; the next report waits until a whole interval has passed. */
  let lastSentAt = 0
  /** The newest reading that arrived inside the interval, to send once it is up. */
  let pending: QueueReading | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  let closed = false

  function unrecoveredPorts(jobs: readonly StoredJob[]): QueuePort[] {
    return QUEUE_PORTS.filter((port) =>
      jobs.some((job) => job.port === port && job.state === 'running' && !claimed.has(job.id))
    )
  }

  function answer(jobs: readonly StoredJob[]): QueueAnswer {
    const unrecovered = unrecoveredPorts(jobs)
    return {
      ok: true,
      ports: QUEUE_PORTS.map((port) => {
        const portJobs = jobs.filter((job) => job.port === port)
        const running = portJobs.find((job) => job.state === 'running')
        return {
          port,
          running: running === undefined ? null : viewOf(jobs, running, unrecovered),
          waiting: portJobs.filter((job) => job.state === 'queued').length,
          unrecovered: unrecovered.includes(port)
        }
      }),
      jobs: jobs.map((job) => viewOf(jobs, job, unrecovered)),
      reading: readingOf(jobs, unrecovered)
    }
  }

  async function deliver(reading: QueueReading, encoded: string): Promise<void> {
    lastSent = encoded
    lastSentAt = Date.now()
    try {
      await orca.host.call('statusBar.update', {
        id: itemId,
        text: reading.text,
        tone: reading.tone,
        tooltip: reading.tooltip
      })
    } catch (error: unknown) {
      // The status bar exists only in the desktop app; a host without one must not fail the worker.
      orca.log(`status bar unavailable: ${String(error)}`)
    }
  }

  /** Sends whatever arrived while the interval was closed, if it still differs from what went out. */
  async function flush(): Promise<void> {
    const next = pending
    pending = null
    if (closed || next === null) return
    const encoded = JSON.stringify(next)
    if (encoded === lastSent) return
    await deliver(next, encoded)
  }

  /** The status bar guard: one report a second at most, and none at all for an unchanged reading. */
  async function send(reading: QueueReading): Promise<void> {
    if (closed) return
    const encoded = JSON.stringify(reading)
    if (encoded === lastSent) return
    const wait = lastSentAt === 0 ? 0 : lastSentAt + STATUS_INTERVAL_MS - Date.now()
    if (wait <= 0) {
      await deliver(reading, encoded)
      return
    }
    pending = reading
    if (timer !== null) return
    timer = setTimeout(() => {
      timer = null
      void flush()
    }, wait)
  }

  /** Reports the queue as it now stands, to the status bar and to every open console. */
  async function announce(jobs: readonly StoredJob[]): Promise<QueueAnswer> {
    const next = answer(jobs)
    await send(next.reading)
    orca.panels.post('queue.changed', next)
    return next
  }

  /**
   * Starts the first Job waiting on `port`, if the Port is free. A queued request is a second run a
   * person asked for, so it starts with `force`: the fingerprint it would have repeated is the one
   * the Job just settled, and a `noop` answer would silently drop the request instead.
   */
  function promote(
    jobs: readonly StoredJob[],
    port: QueuePort,
    runnerId: string | undefined
  ): { jobs: StoredJob[]; started: StoredJob | null } {
    if (jobs.some((job) => job.port === port && job.state === 'running')) return { jobs: [...jobs], started: null }
    const waiting = jobs.find((job) => job.port === port && job.state === 'queued')
    if (waiting === undefined) return { jobs: [...jobs], started: null }

    const started = stageRun(waiting.dir, { stage: waiting.stage, force: true, runnerId })
    if (!started.ok) {
      // A queued Job whose input has gone since it queued is not silently dropped: it becomes the
      // failure the Pipeline Tab already knows how to show, and the Port moves on to the next one.
      const failed: StoredJob = {
        ...waiting,
        state: 'failed',
        error: { kind: started.error.code, message: started.error.message }
      }
      return { jobs: jobs.map((job) => (job.id === waiting.id ? failed : job)), started: null }
    }
    if (started.state === 'noop') {
      // Nothing left to do for this request: the Stage already holds the run it would produce.
      return { jobs: jobs.filter((job) => job.id !== waiting.id), started: null }
    }
    const running: StoredJob = {
      id: started.stageRunId,
      port,
      stage: waiting.stage,
      dir: waiting.dir,
      episode: waiting.episode,
      state: 'running',
      requestedAt: waiting.requestedAt,
      startedAt: started.startedAt,
      ...(runnerId === undefined ? {} : { runnerId })
    }
    claimed.add(running.id)
    return { jobs: jobs.map((job) => (job.id === waiting.id ? running : job)), started: running }
  }

  /**
   * The Job a settled Stage Run leaves behind, and the state to answer with. `succeeded` and
   * `skipped` need no queue slot; `blocked` and `failed` stay where a person can see and clear them.
   */
  function settleOutcome(job: StoredJob, outcome: StageOutcome): { state: StageOutcome['state']; job: StoredJob | null } {
    switch (outcome.state) {
      case 'succeeded':
      case 'skipped':
        return { state: outcome.state, job: null }
      case 'blocked':
        return { state: 'blocked', job: { ...job, state: 'blocked', blockedReason: outcome.reason } }
      case 'failed':
        return {
          state: 'failed',
          job: { ...job, state: 'failed', error: { kind: outcome.error.kind, message: outcome.error.message } }
        }
    }
  }

  /** The view of one Job in the answer just built; it was in `jobs`, so a miss is a bug. */
  function viewIn(answer: QueueAnswer, id: string): QueueJobView {
    const view = answer.jobs.find((job) => job.id === id)
    if (view === undefined) throw new Error(`the queue answered without the Job ${id} it holds`)
    return view
  }

  return {
    async get() {
      return answer(await loadJobs(storage))
    },

    async run(input) {
      const port = portFor(input.stage)
      if (port === null) {
        return {
          ok: false,
          error: {
            code: 'port-not-serialized',
            message: `${input.stage} is not one of the two machine-level Ports (Spec §4.10); run it through stage.run.`
          }
        }
      }
      const jobs = await loadJobs(storage)
      const now = new Date().toISOString()
      const busy = jobs.find((job) => job.port === port && job.state === 'running')
      // Guard 2: the Port has a `running` row this process did not start, so nobody can watch it.
      // A place in line would be a promise nobody can keep, and starting beside it is the double
      // bill the whole queue exists to prevent: the request is refused until a person acts.
      if (busy !== undefined && !claimed.has(busy.id)) {
        return {
          ok: false,
          error: {
            code: 'unrecovered-run',
            message: `${PORT_LABEL[port]} is still running ${busy.stage} · ${busy.episode}, and this restart cannot claim it. It may still be running outside, so check it with the manual tier, then recover or cancel it before running anything else there.`
          }
        }
      }
      if (busy !== undefined) {
        // Guard 1: the Port already runs a Job, so this request takes a place in line and never
        // reaches the Stage machine. That is the whole of the single-flight guarantee.
        const queued: StoredJob = {
          id: queuedJobId({ dir: input.dir, stage: input.stage, requestedAt: now }, jobs.length),
          port,
          stage: input.stage,
          dir: input.dir,
          episode: basename(input.dir),
          state: 'queued',
          requestedAt: now
        }
        const next = [...jobs, queued]
        await saveJobs(storage, next)
        const view = viewIn(await announce(next), queued.id)
        return { ok: true, state: 'queued', job: view, ahead: view.ahead ?? 1 }
      }

      const started = stageRun(input.dir, {
        stage: input.stage,
        force: input.force === true,
        runnerId: input.runnerId
      })
      if (!started.ok) return { ok: false, error: started.error }
      if (started.state === 'noop') {
        return { ok: true, state: 'noop', fingerprint: started.fingerprint, runId: started.runId }
      }
      // A Stage that was blocked or failed and is started again is the same Job, retried: the old
      // row would otherwise sit in the Queue Tab beside the run that replaced it.
      const running: StoredJob = {
        id: started.stageRunId,
        port,
        stage: input.stage,
        dir: input.dir,
        episode: basename(input.dir),
        state: 'running',
        requestedAt: started.startedAt,
        startedAt: started.startedAt,
        ...(input.runnerId === undefined ? {} : { runnerId: input.runnerId })
      }
      claimed.add(running.id)
      const kept = jobs.filter(
        (job) =>
          !(
            job.dir === input.dir &&
            job.stage === input.stage &&
            (job.state === 'blocked' || job.state === 'failed')
          )
      )
      const next = [...kept, running]
      await saveJobs(storage, next)
      return {
        ok: true,
        state: 'running',
        job: viewIn(await announce(next), running.id),
        stageRunId: started.stageRunId,
        fingerprint: started.fingerprint,
        startedAt: started.startedAt
      }
    },

    async finish(input) {
      const jobs = await loadJobs(storage)
      const job = jobs.find((entry) => entry.id === input.jobId)
      if (job === undefined) {
        return { ok: false, error: { code: 'job-unknown', message: `${input.jobId} is not a Job this queue holds.` } }
      }
      if (job.state !== 'running') {
        return {
          ok: false,
          error: { code: 'request-invalid', message: `only a running Job settles; ${input.jobId} is ${job.state}.` }
        }
      }
      const settled = stageFinish(job.dir, { stage: job.stage, stageRunId: job.id, result: input.result })
      if (!settled.ok) return { ok: false, error: settled.error }
      const settledOutcome = settleOutcome(job, input.result)
      const left = settledOutcome.job
      claimed.delete(job.id)
      const withoutJob =
        left === null ? jobs.filter((entry) => entry.id !== job.id) : jobs.map((entry) => (entry.id === job.id ? left : entry))
      const promoted = promote(withoutJob, job.port, job.runnerId)
      await saveJobs(storage, promoted.jobs)
      const reported = await announce(promoted.jobs)
      return {
        ok: true,
        state: settledOutcome.state,
        job: left === null ? null : viewIn(reported, left.id),
        started: promoted.started === null ? null : viewIn(reported, promoted.started.id)
      }
    },

    async progress(input) {
      const jobs = await loadJobs(storage)
      const job = jobs.find((entry) => entry.id === input.jobId)
      if (job === undefined) {
        return { ok: false, error: { code: 'job-unknown', message: `${input.jobId} is not a Job this queue holds.` } }
      }
      if (job.state !== 'running') {
        return {
          ok: false,
          error: { code: 'request-invalid', message: `only a running Job reports progress; ${input.jobId} is ${job.state}.` }
        }
      }
      const { done, total } = input
      if (!Number.isInteger(done) || !Number.isInteger(total) || done < 0 || total < 0 || done > total) {
        return {
          ok: false,
          error: { code: 'request-invalid', message: 'done and total are whole numbers, 0 ≤ done ≤ total.' }
        }
      }
      const withProgress: StoredJob = { ...job, progress: { done, total } }
      const next = jobs.map((entry) => (entry.id === job.id ? withProgress : entry))
      await saveJobs(storage, next)
      // Deliberately neither reported nor posted: a percentage is not a change of reading, and the
      // status bar must not repaint as a Job's progress ticks (Spec §4.10 guard 3).
      return { ok: true, job: viewOf(next, withProgress, unrecoveredPorts(next)) }
    },

    async recover(input) {
      const jobs = await loadJobs(storage)
      const job = jobs.find((entry) => entry.id === input.jobId)
      if (job === undefined) {
        return { ok: false, error: { code: 'job-unknown', message: `${input.jobId} is not a Job this queue holds.` } }
      }
      // Nothing to claim: the Job already settled, or it is waiting where a person can see it.
      if (job.state !== 'running') return { ok: true, state: 'nothing-to-recover', job: null }
      // This process takes the run back. The Queue Tab narrows to `cancel`, and the Port answers
      // `queued` for the next request instead of refusing it.
      claimed.add(job.id)
      const reported = await announce(jobs)
      return { ok: true, state: 'observing', job: viewIn(reported, job.id) }
    },

    async cancel(input) {
      const jobs = await loadJobs(storage)
      const job = jobs.find((entry) => entry.id === input.jobId)
      if (job === undefined) {
        return { ok: false, error: { code: 'job-unknown', message: `${input.jobId} is not a Job this queue holds.` } }
      }
      if (job.state === 'running') {
        // Close the Stage Run as `cancelled` so the descriptor never keeps claiming work nobody
        // watches. A refusal here (the row already moved on) is the caller's business, not a
        // reason to keep the Port occupied: the Job still leaves and the Port still frees.
        stageFinish(job.dir, {
          stage: job.stage,
          stageRunId: job.id,
          result: {
            state: 'failed',
            error: {
              kind: 'cancelled',
              message: `${job.stage} was cancelled from the Queue Tab; its Runner is no longer observed.`
            }
          }
        })
        claimed.delete(job.id)
      }
      const left = jobs.filter((entry) => entry.id !== job.id)
      const promoted = job.state === 'running' ? promote(left, job.port, job.runnerId) : { jobs: left, started: null }
      await saveJobs(storage, promoted.jobs)
      const reported = await announce(promoted.jobs)
      return {
        ok: true,
        state: 'cancelled',
        started: promoted.started === null ? null : viewIn(reported, promoted.started.id)
      }
    },

    async publish() {
      if (closed) return
      const jobs = await loadJobs(storage)
      await send(readingOf(jobs, unrecoveredPorts(jobs)))
    },

    close() {
      closed = true
      if (timer !== null) {
        clearTimeout(timer)
        timer = null
      }
      pending = null
    }
  }
}
