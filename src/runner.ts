// The Runner is the one thing between a Job and the machine that runs it (Spec §4.3.3, ADR-0006).
// Four verbs — `start`, `poll`, `cancel`, `recover` — and two tiers this ticket ships: `inline`,
// a child of this worker, and `manual`, a command a person pastes into their own shell. The
// `launchd` tier is M3-2's and is not pretended here; a Job that outgrows `inline` is told so by
// name, never quietly left running.
//
// What is hidden behind these four verbs: that the inline tier's exit status only exists while this
// process holds the child's pipe, that a single `poll` never waits longer than its cap, that the cap
// is what makes a long Job a *different tier's* Job rather than a slow one, that a manual handle is
// judged by whether its artifacts arrived, and that a command a person will paste is quoted and
// parsed by `sh -n` before it is ever printed.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Job } from './ports.ts'

/**
 * Spec §4.3.4: no single `inline` wait may exceed 30 s. A Job still running at the cap is not slow,
 * it belongs to `launchd` or `manual`, and the run answers `failed{kind:"needs-long-runner"}`.
 */
export const INLINE_WAIT_CAP_MS = 30_000
/** How often a waiting `poll` looks at the child: fine-grained enough, and no busier than a file. */
const POLL_INTERVAL_MS = 25
/** How much of a Job's output is kept: enough for a tail a person reads, never a whole render log. */
const MAX_OUTPUT_CHARS = 64 * 1024
/** Lines of that output a snapshot carries back. */
const TAIL_LINES = 6

/** The two tiers this ticket ships (Spec §4.3.3). `launchd` is M3-2's. */
export type Tier = 'inline' | 'manual'

/**
 * What `start()` hands back. `runnerId` is what a Stage Run records, so a restarted worker can ask
 * whether the run is still anybody's; `pid` exists only where this plugin started a process, and a
 * manual handle has none because the process is a person's.
 */
export type RunnerHandle = {
  runnerId: string
  tier: Tier
  pid?: number
  /** The command line as a person would type it, quoted: both tiers carry it, and the manual tier
   *  prints it. */
  command: string
  /** The artifacts the Job promised, Episode-relative: the manual tier is judged by their arrival. */
  outputs: readonly string[]
  cwd: string
  startedAt: string
}

/** One look at a run (Spec §4.3.3). `gone` is not `failed`: nothing reported an exit at all. */
export type RunnerSnapshot = {
  phase: 'pending' | 'running' | 'succeeded' | 'failed' | 'gone'
  exitCode?: number
  /** The last lines a person would want to read, newest last. */
  tail: string[]
  error?: { kind: string; message: string }
}

export type Runner = {
  /** Starts the Job. A manual handle starts nothing: it validates and prints. */
  start(job: Job): Promise<RunnerHandle>
  /**
   * Waits up to `waitCapMs` (never more than the inline cap) and answers where the run stands. The
   * inline tier stops a run it refuses to keep waiting for, so a later retry cannot pay for the same
   * work twice (ADR-0006).
   */
  poll(handle: RunnerHandle, options?: { waitCapMs?: number }): Promise<RunnerSnapshot>
  /** Stops the run, if this tier owns a process to stop. A printed command is not one. */
  cancel(handle: RunnerHandle): Promise<void>
  /** Claims a run again after a restart, or answers null when this tier cannot (Spec §4.2.3 rule 3). */
  recover(handle: RunnerHandle): Promise<RunnerHandle | null>
}

/** The run state this process holds for one handle; absent after a restart, by construction. */
type Live = {
  child: ChildProcess
  output: string
  exit: { code: number | null; signal: string | null } | null
  failure: { kind: string; message: string } | null
}

/** Every inline run this worker started. A restart empties it, which is the point (ADR-0006). */
const live = new Map<string, Live>()

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms)
  })
}

/** The cap a `poll` may wait: the caller may ask for less, never for more than Spec §4.3.4 allows. */
function capOf(waitCapMs: number | undefined): number {
  if (waitCapMs === undefined) return INLINE_WAIT_CAP_MS
  return Math.max(0, Math.min(waitCapMs, INLINE_WAIT_CAP_MS))
}

function tailOf(output: string): string[] {
  const lines = output
    .split('\n')
    .map((line) => line.trimEnd())
    .filter((line) => line !== '')
  return lines.slice(-TAIL_LINES)
}

/** One token as a shell reads it back: bare when that is unambiguous, single-quoted otherwise. */
function shellToken(token: string): string {
  if (/^[A-Za-z0-9_@%+=:,./-]+$/.test(token)) return token
  return `'${token.split("'").join(`'\\''`)}'`
}

/**
 * The whole command, ready to paste: the Episode folder first, because a Job's relative arguments
 * only mean something there. `sh -n` is what proves a person's shell can read it (Spec §4.3.3).
 */
export function commandLine(job: Pick<Job, 'program' | 'args' | 'cwd'>): string {
  const argv = [job.program, ...job.args].map(shellToken).join(' ')
  return `cd ${shellToken(job.cwd)} && ${argv}`
}

/** What `sh -n` thinks of a command. Empty means a shell parses it, which is all it ever means. */
function shellSyntaxProblems(command: string): string[] {
  const dir = mkdtempSync(join(tmpdir(), 'video-studio-manual-'))
  try {
    const file = join(dir, 'job.sh')
    writeFileSync(file, `${command}\n`)
    // `-n` reads a script and stops: a manual command is checked, never run, by this call.
    const answer = spawnSync('sh', ['-n', file], { encoding: 'utf8' })
    if (answer.status === 0) return []
    return [answer.stderr.trim() === '' ? 'sh -n refused the command' : answer.stderr.trim()]
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/** Every artifact a manual run promised and did not leave behind, Episode-relative. */
function missingOutputs(handle: RunnerHandle): string[] {
  const printedAt = Date.parse(handle.startedAt)
  return handle.outputs.filter((relative) => {
    const file = join(handle.cwd, relative)
    // An artifact that was already there when the command was printed proves nothing about the
    // person having run it, so the manual tier keeps waiting for one that arrives afterwards.
    return !existsSync(file) || statSync(file).mtimeMs < printedAt
  })
}

/**
 * The inline tier: a child of this worker (Spec §4.3.3). Its own cost is recorded rather than
 * hidden — "插件禁用 = 队列停" (ADR-0006) is why a `running` Stage Run has to be recoverable, and why
 * this tier answers null to any handle its own memory does not hold.
 */
const inline: Runner = {
  async start(job) {
    const child = spawn(job.program, job.args, { cwd: job.cwd, stdio: ['ignore', 'pipe', 'pipe'] })
    const runnerId = `inline-${sha256(`${job.id}\u0000${String(child.pid)}\u0000${String(Date.now())}`).slice(0, 16)}`
    const entry: Live = { child, output: '', exit: null, failure: null }
    live.set(runnerId, entry)

    for (const stream of [child.stdout, child.stderr]) {
      stream?.on('data', (chunk) => {
        if (entry.output.length >= MAX_OUTPUT_CHARS) return
        entry.output += chunk.toString()
      })
    }
    child.on('error', (error) => {
      // A Program that is not installed never produces an exit status: this is that answer.
      entry.failure = {
        kind: error.code === 'ENOENT' ? 'provider-unavailable' : 'spawn-failed',
        message:
          error.code === 'ENOENT'
            ? `${job.program} was not found: the Job's Program is not installed or not executable.`
            : `${job.program} could not be started: ${error.message ?? 'unknown error'}.`
      }
      entry.exit = { code: null, signal: null }
    })
    child.on('exit', (code, signal) => {
      entry.exit = { code, signal }
    })

    const handle: RunnerHandle = {
      runnerId,
      tier: 'inline',
      command: commandLine(job),
      outputs: job.outputs,
      cwd: job.cwd,
      startedAt: new Date().toISOString()
    }
    if (child.pid !== undefined) handle.pid = child.pid
    return handle
  },

  async poll(handle, options) {
    const entry = live.get(handle.runnerId)
    if (entry === undefined) {
      // This worker never opened that pipe: a restart, or a handle from another worker.
      return {
        phase: 'gone',
        tail: [],
        error: {
          kind: 'interrupted',
          message: 'this worker holds no pipe for that run: it was started before the restart.'
        }
      }
    }

    const deadline = performance.now() + capOf(options?.waitCapMs)
    while (entry.exit === null && performance.now() < deadline) await sleep(POLL_INTERVAL_MS)
    const tail = tailOf(entry.output)

    if (entry.failure !== null) return { phase: 'failed', tail, error: entry.failure }
    if (entry.exit === null) {
      // Still running at the cap: the inline tier must not own a Job it cannot finish waiting for.
      stop(handle)
      return {
        phase: 'failed',
        tail,
        error: {
          kind: 'needs-long-runner',
          message:
            'this Job outlived the inline tier: one wait never exceeds 30 s (Spec §4.3.4). The inline run was stopped; run it on the launchd tier, or print its command on the manual tier.'
        }
      }
    }

    const { code, signal } = entry.exit
    if (code === 0) return { phase: 'succeeded', exitCode: 0, tail }
    if (code === null) {
      return {
        phase: 'gone',
        tail,
        error: {
          kind: 'interrupted',
          message: `the process ended on ${signal ?? 'an unknown signal'} without an exit status.`
        }
      }
    }
    return {
      phase: 'failed',
      exitCode: code,
      tail,
      error: { kind: 'exit-code', message: `the Job exited ${String(code)}.` }
    }
  },

  async cancel(handle) {
    stop(handle)
  },

  async recover(handle) {
    // Spec §4.2.3 rule 3 and ADR-0006: an inline run is claimable only while this process still
    // holds its pipe. Anything else is "the pipe is gone", never "well, the pid is alive".
    const entry = live.get(handle.runnerId)
    return entry !== undefined && entry.exit === null ? handle : null
  }
}

/** Stops one run this process still holds, if it is still running. */
function stop(handle: RunnerHandle): void {
  const entry = live.get(handle.runnerId)
  if (entry === undefined || entry.exit !== null) return
  entry.child.kill('SIGTERM')
}

/**
 * The manual tier: the command is printed, a person runs it, and their artifacts are the receipt
 * (Spec §4.3.3's `manual` row). Nothing here starts a process, so `cancel` has nothing to stop and
 * `recover` always succeeds: the command a person was given does not expire.
 */
const manual: Runner = {
  async start(job) {
    const command = commandLine(job)
    const problems = shellSyntaxProblems(command)
    if (problems.length > 0) {
      throw Object.assign(new Error(`the manual command is not valid shell: ${problems.join(' ')}`), {
        code: 'invalid_params'
      })
    }
    return {
      runnerId: `manual-${sha256(command).slice(0, 16)}`,
      tier: 'manual',
      command,
      outputs: job.outputs,
      cwd: job.cwd,
      startedAt: new Date().toISOString()
    }
  },

  async poll(handle) {
    if (handle.outputs.length === 0) {
      // Nothing will appear on disk, so only a person can say this run is done.
      return { phase: 'pending', tail: ['a person confirms this Job: it leaves no artifact to watch.'] }
    }
    const missing = missingOutputs(handle)
    if (missing.length === 0) return { phase: 'succeeded', tail: ['every expected artifact is on disk.'] }
    return { phase: 'pending', tail: [`waiting for ${missing.join(', ')}.`] }
  },

  async cancel() {
    // A printed command is not a process this plugin can stop: nothing to cancel, nothing owned.
  },

  async recover(handle) {
    return handle
  }
}

/** The tier's Runner, by name. A tier this build does not ship is refused by the caller. */
export function runnerFor(tier: Tier): Runner {
  return tier === 'manual' ? manual : inline
}

/** The two Runners, for the worker's handlers and for a caller that wants a named one. */
export { inline, manual }

/**
 * The four Runner verbs as plain functions of a handle, for the worker's handlers. Each asks the
 * handle's own tier, so a Job started by one tier is never cancelled or polled by another.
 */
export async function pollRunner(handle: RunnerHandle, waitCapMs?: number): Promise<RunnerSnapshot> {
  return runnerFor(handle.tier).poll(handle, { waitCapMs })
}

export async function cancelRunner(handle: RunnerHandle): Promise<void> {
  await runnerFor(handle.tier).cancel(handle)
}

export async function recoverRunner(handle: RunnerHandle): Promise<RunnerHandle | null> {
  return runnerFor(handle.tier).recover(handle)
}
