// The ninth capability Port (Spec §4.3.2): `avatar-gpu` behind the `lip-sync` Stage, exposing the
// same three verbs (`probe` / `plan` / `run`) as the eight Ports in `src/ports.ts`. Heavy GPU work
// defaults to the `launchd` tier so a reload never drops it mid-run, and this module never starts a
// billable session behind a caller's back: `probe()` runs only the read-only `sessions` listing,
// and `run()` refuses a Dry Run before touching any Runner.
//
// `src/ports.ts` keeps its M3-1 eight-Port union, so this module carries its own `AvatarGpuJob`
// and `AvatarGpuGate` types without modifying `ports.ts` or `stages.ts`.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { readEpisode } from './descriptor.ts'
import { launchdRunner, type LaunchdHandle, type LaunchdRunner } from './launchd-runner.ts'
import type { StageRunResult } from './ports.ts'

export const AVATAR_GPU_PORT = 'avatar-gpu'
export const AVATAR_GPU_STAGE = 'lip-sync'
export const DEFAULT_GPU_PROGRAM = 'colab-cli'

export type GpuExec = (program: string, args: string[]) => { status: number | null; stdout: string; stderr?: string }

export type AvatarGpuProbeAnswer =
  | { ok: true; port: 'avatar-gpu'; provider: string; detail: string[]; assignments: { active: number; rate: string } }
  | { ok: false; port: 'avatar-gpu'; provider: string; reason: string; remedy: string }

export type AvatarGpuGate = { id: string; port: 'avatar-gpu'; unit: string; severity: 'gate' | 'advisory' }

export type AvatarGpuJob = {
  id: string
  port: 'avatar-gpu'
  stage: 'lip-sync'
  label: string
  program: string
  args: string[]
  cwd: string
  outputs: string[]
}

export type AvatarGpuPlanAnswer =
  | { ok: true; port: 'avatar-gpu'; stage: 'lip-sync'; tier: 'launchd'; jobs: AvatarGpuJob[]; gates: AvatarGpuGate[] }
  | { ok: false; error: { code: 'episode-unreadable' | 'input-invalid' | 'request-invalid'; message: string } }

export type AvatarGpuRunAnswer =
  | { ok: true; port: 'avatar-gpu'; job: AvatarGpuJob; result: StageRunResult; handle: LaunchdHandle; tail: string[] }
  | { ok: false; error: { code: 'dry-run' | 'request-invalid'; message: string } }

/** Default read-only executor with a 5 s cap so an unresponsive CLI cannot stall `probe()`. */
function defaultGpuExec(program: string, args: string[]): { status: number | null; stdout: string; stderr?: string } {
  const answer = spawnSync(program, args, { encoding: 'utf8', timeout: 5_000 })
  return {
    status: answer.error === undefined ? answer.status : null,
    stdout: answer.stdout ?? '',
    stderr: answer.stderr ?? ''
  }
}

/**
 * Checks whether the `avatar-gpu` Provider is reachable by running only its read-only `sessions`
 * listing. Never invokes `create`, `assign`, `connect`, or `new` so probing cannot incur billing.
 */
export async function probeAvatarGpu(input?: {
  dir?: string
  program?: string
  exec?: GpuExec
}): Promise<AvatarGpuProbeAnswer> {
  const program = input?.program ?? DEFAULT_GPU_PROGRAM
  const exec = input?.exec ?? defaultGpuExec
  const answer = exec(program, ['sessions'])
  if (answer.status !== 0) {
    return {
      ok: false,
      port: AVATAR_GPU_PORT,
      provider: program,
      reason: `${program} sessions could not answer: the Provider is not installed or not signed in.`,
      remedy:
        'Install the Colab CLI (pip install colab-cli) and sign in, or bind another avatar-gpu Provider in the Preset. This plugin never starts a billable GPU session.'
    }
  }

  const activeMatch = /Active assignments\s*[:=]\s*(\d+)/.exec(answer.stdout)
  const rateMatch = /(\d+(?:\.\d+)?)\s*\/\s*hr/.exec(answer.stdout)
  // Refuse an unreadable listing rather than inventing a zero-cost readout a caller might trust.
  if (activeMatch === null && rateMatch === null) {
    return {
      ok: false,
      port: AVATAR_GPU_PORT,
      provider: program,
      reason: `${program} sessions returned an unreadable listing without Active assignments or hourly billing.`,
      remedy:
        'Bind another avatar-gpu Provider or ensure the Provider reports Active assignments and an hourly rate. This plugin never starts a billable GPU session.'
    }
  }

  const active = activeMatch === null ? 0 : Number(activeMatch[1])
  const rate = rateMatch === null ? '0.00/hr' : rateMatch[0].replace(/\s+/g, '')
  return {
    ok: true,
    port: AVATAR_GPU_PORT,
    provider: program,
    detail: [
      `program ${program}`,
      `Active assignments: ${String(active)}`,
      `billing ${rate}`,
      'read-only: the sessions listing never starts a session'
    ],
    assignments: { active, rate }
  }
}

type Shot = { id: string; from: string; to: string }

function parseShots(file: string, label: string): { ok: true; shots: Shot[] } | { ok: false; message: string } {
  if (!existsSync(file)) {
    return { ok: false, message: `${label} is not on disk: avatar-gpu needs the Shot table.` }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return { ok: false, message: `${label} is not valid JSON, so it holds no Shot table.` }
  }

  let list: unknown[] | null = null
  if (Array.isArray(parsed)) list = parsed
  else if (typeof parsed === 'object' && parsed !== null && Array.isArray((parsed as { shots?: unknown }).shots)) {
    list = (parsed as { shots: unknown[] }).shots
  }
  if (list === null) {
    return { ok: false, message: `${label} must hold a list of Shots.` }
  }

  const shots: Shot[] = []
  for (const entry of list) {
    if (typeof entry !== 'object' || entry === null) {
      return { ok: false, message: 'every Shot must be an object with id, from, and to.' }
    }
    const record = entry as Record<string, unknown>
    const id = typeof record.id === 'string' && record.id.trim() !== '' ? record.id : null
    if (id === null) return { ok: false, message: 'every Shot needs a non-empty string id.' }

    const toSeconds = (value: unknown): string | null => {
      if (typeof value === 'number' && Number.isFinite(value)) return String(value)
      if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) {
        return String(Number(value))
      }
      return null
    }
    const from = toSeconds(record.from)
    const to = toSeconds(record.to)
    if (from === null || to === null) {
      return { ok: false, message: `Shot ${id} needs numeric from and to seconds.` }
    }
    shots.push({ id, from, to })
  }
  return { ok: true, shots }
}

/** Plans one `launchd` Job per Shot in the Episode's Shot table without starting anything. */
export async function planAvatarGpu(input: {
  dir: string
  program?: string
  settings?: Record<string, unknown>
}): Promise<AvatarGpuPlanAnswer> {
  const read = readEpisode(input.dir)
  if (!read.ok) {
    return { ok: false, error: { code: 'episode-unreadable', message: read.error.message } }
  }

  const paths = read.descriptor.paths
  const shotsPath =
    typeof paths === 'object' && paths !== null && !Array.isArray(paths)
      ? (paths as Record<string, unknown>).shots
      : undefined
  if (typeof shotsPath !== 'string' || shotsPath.trim() === '') {
    return { ok: false, error: { code: 'input-invalid', message: 'the descriptor must declare paths.shots.' } }
  }

  const parsedShots = parseShots(join(input.dir, shotsPath), shotsPath)
  if (!parsedShots.ok) {
    return { ok: false, error: { code: 'input-invalid', message: parsedShots.message } }
  }

  const settingProgram = input.settings?.['avatar-gpu.program']
  const program = (input.program ?? (typeof settingProgram === 'string' ? settingProgram : '')).trim()
  if (program === '') {
    return {
      ok: false,
      error: {
        code: 'request-invalid',
        message:
          'no Program is bound to avatar-gpu: set settings["avatar-gpu.program"] in the Episode or pass program. This Port never guesses a GPU command line.'
      }
    }
  }

  const cwd = resolve(input.dir)
  const jobs: AvatarGpuJob[] = parsedShots.shots.map((shot, index) => ({
    id: `avatar-gpu.${String(index + 1)}`,
    port: AVATAR_GPU_PORT,
    stage: AVATAR_GPU_STAGE,
    label: `lip-sync ${shot.id} ${shot.from}–${shot.to}s`,
    program,
    args: ['lipsync', '--shot', shot.id, '--from', shot.from, '--to', shot.to, '--out', `lip-sync/${shot.id}.mp4`],
    cwd,
    outputs: [`lip-sync/${shot.id}.mp4`]
  }))

  return {
    ok: true,
    port: AVATAR_GPU_PORT,
    stage: AVATAR_GPU_STAGE,
    tier: 'launchd',
    jobs,
    gates: [{ id: 'lip-sync.artifacts', port: AVATAR_GPU_PORT, unit: 'count', severity: 'gate' }]
  }
}

/**
 * Starts one planned `avatar-gpu` Job on the `launchd` tier and maps the polled snapshot onto a
 * `StageRunResult`. Refuses Dry Runs immediately before touching any Runner.
 */
export async function runAvatarGpu(input: {
  job: AvatarGpuJob
  fingerprint: string
  dryRun: boolean
  waitCapMs?: number
  runner?: LaunchdRunner
}): Promise<AvatarGpuRunAnswer> {
  if (input.dryRun) {
    return {
      ok: false,
      error: {
        code: 'dry-run',
        message:
          'a Dry Run starts no GPU Job: this Port never bills a Dry Run (Spec §4.6.1). Ask again with dryRun: false to start it.'
      }
    }
  }

  const runner = input.runner ?? launchdRunner
  const { job } = input
  const handle = await runner.start(job)
  const snapshot = await runner.poll(handle, { waitCapMs: input.waitCapMs })

  let result: StageRunResult
  switch (snapshot.phase) {
    case 'succeeded': {
      const outputs = job.outputs.map((relative) => {
        const file = join(job.cwd, relative)
        if (!existsSync(file)) return { path: relative, bytes: 0, sha256: '' }
        return {
          path: relative,
          bytes: statSync(file).size,
          sha256: createHash('sha256').update(readFileSync(file)).digest('hex')
        }
      })
      result = { state: 'succeeded', fingerprint: input.fingerprint, outputs }
      break
    }
    case 'failed':
      result = {
        state: 'failed',
        error: snapshot.error ?? { kind: 'exit-code', message: 'the Job failed without saying why.' }
      }
      break
    case 'gone':
      result = {
        state: 'failed',
        error: {
          kind: 'interrupted',
          message:
            'the launchd Job disappeared: confirm it by hand with the manual tier before running it again (Spec §4.2.3 rule 3).'
        }
      }
      break
    // Long-running GPU work still in progress or awaiting launchd relaunch is blocked, not failed.
    case 'pending':
    case 'running':
      result = { state: 'blocked', reason: 'quota', unblockedBy: 'launchd.job.completed' }
      break
  }

  return { ok: true, port: AVATAR_GPU_PORT, job, result, handle, tail: snapshot.tail }
}

/** The `avatar-gpu` Port bundled in the same three-verb shape as `src/ports.ts`. */
export const avatarGpuPort: {
  probe: typeof probeAvatarGpu
  plan: typeof planAvatarGpu
  run: typeof runAvatarGpu
} = {
  probe: probeAvatarGpu,
  plan: planAvatarGpu,
  run: runAvatarGpu
}
