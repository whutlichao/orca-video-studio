// The third Runner tier (Spec §4.3.3): long-running macOS work handed to launchd so a plugin
// reload or worker save cannot drop it mid-flight. Hidden behind this module: the XML plist shape
// (including KeepAlive={SuccessfulExit:false}), the `launchctl` bootstrap/print/bootout lifecycle,
// exit-status interpretation, and the bounded backoff slices Spec §4.3.4 requires. Callers never
// build a plist by hand, never invoke `launchctl` directly, and never kill a foreign process.
//
// `src/runner.ts` keeps the M3-1 `Tier` union (`'inline' | 'manual'`), so this module defines its
// own `LaunchdHandle` (`tier: 'launchd'`) rather than widening that contract here. Every command
// runs through an injectable `LaunchdExec` so tests never touch the machine's real launchd.
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/** Spec §4.3.4: no single wait slice may exceed 20 seconds so cancellation stays responsive. */
export const LAUNCHD_MAX_SLICE_MS = 20_000

export type LaunchdSpec = {
  label: string
  program: string
  args: readonly string[]
  cwd: string
  stdout: string
  stderr: string
  env?: Record<string, string>
}

export type LaunchdExecAnswer = { status: number | null; stdout: string; stderr?: string }
export type LaunchdExec = (program: string, args: string[]) => LaunchdExecAnswer

export type LaunchdRunnerOptions = {
  exec?: LaunchdExec
  plistDir?: string
  now?: () => number
  sleep?: (ms: number) => Promise<void>
  launchctl?: string
  domain?: string
}

export type LaunchdPlist = { label: string; path: string; xml: string }

export type LaunchdJob = {
  id: string
  label: string
  program: string
  args: string[]
  cwd: string
  outputs: string[]
}

export type LaunchdHandle = {
  runnerId: string
  tier: 'launchd'
  command: string
  outputs: readonly string[]
  cwd: string
  startedAt: string
  plistPath: string
}

export type LaunchdSnapshot = {
  phase: 'pending' | 'running' | 'succeeded' | 'failed' | 'gone'
  exitCode?: number
  tail: string[]
  error?: { kind: string; message: string }
}

export type LaunchdRunner = {
  start(job: LaunchdJob): Promise<LaunchdHandle>
  poll(handle: LaunchdHandle, options?: { waitCapMs?: number }): Promise<LaunchdSnapshot>
  cancel(handle: LaunchdHandle): Promise<void>
  recover(handle: LaunchdHandle): Promise<LaunchdHandle | null>
}

/** Escapes XML text so arbitrary paths, arguments, or environment values stay valid plist XML. */
function escapeXml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;')
}

/**
 * Renders a launchd property list for one Job.
 *
 * `KeepAlive` sets `SuccessfulExit` to `false`: a Job that exits 4 signals an untrustworthy clock
 * or driver so launchd relaunches it, while a clean exit 0 stops without restarting.
 */
export function renderLaunchdPlist(spec: LaunchdSpec): string {
  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    '<dict>',
    '  <key>Label</key>',
    `  <string>${escapeXml(spec.label)}</string>`,
    '  <key>ProgramArguments</key>',
    '  <array>',
    `    <string>${escapeXml(spec.program)}</string>`
  ]
  for (const arg of spec.args) {
    lines.push(`    <string>${escapeXml(arg)}</string>`)
  }
  lines.push(
    '  </array>',
    '  <key>WorkingDirectory</key>',
    `  <string>${escapeXml(spec.cwd)}</string>`,
    '  <key>StandardOutPath</key>',
    `  <string>${escapeXml(spec.stdout)}</string>`,
    '  <key>StandardErrorPath</key>',
    `  <string>${escapeXml(spec.stderr)}</string>`
  )
  if (spec.env !== undefined) {
    lines.push('  <key>EnvironmentVariables</key>', '  <dict>')
    for (const [key, value] of Object.entries(spec.env)) {
      lines.push(`    <key>${escapeXml(key)}</key>`, `    <string>${escapeXml(value)}</string>`)
    }
    lines.push('  </dict>')
  }
  lines.push(
    '  <key>RunAtLoad</key>',
    '  <true/>',
    '  <key>KeepAlive</key>',
    '  <dict>',
    '    <key>SuccessfulExit</key>',
    '    <false/>',
    '  </dict>',
    '</dict>',
    '</plist>'
  )
  return `${lines.join('\n')}\n`
}

/** Writes the rendered plist under `plistDir/<label>.plist`, creating parent folders as needed. */
export function writeLaunchdPlist(spec: LaunchdSpec, plistDir: string): LaunchdPlist {
  mkdirSync(plistDir, { recursive: true })
  const path = join(plistDir, `${spec.label}.plist`)
  const xml = renderLaunchdPlist(spec)
  writeFileSync(path, xml)
  return { label: spec.label, path, xml }
}

/** Bounds one backoff wait slice to `[0, LAUNCHD_MAX_SLICE_MS]`; non-finite input yields 0. */
export function backoffSlice(remainingMs: number): number {
  if (!Number.isFinite(remainingMs)) return 0
  return Math.max(0, Math.min(LAUNCHD_MAX_SLICE_MS, remainingMs))
}

/**
 * Sleeps up to `totalMs` in slices of at most `LAUNCHD_MAX_SLICE_MS`, measuring elapsed time with
 * a monotonic clock (`performance.now()` by default) rather than wall-clock `Date.now()`.
 */
export async function waitWithSlices(
  totalMs: number,
  options?: { now?: () => number; sleep?: (ms: number) => Promise<void> }
): Promise<{ slices: number[]; elapsedMs: number }> {
  const now = options?.now ?? (() => performance.now())
  const sleep =
    options?.sleep ??
    ((ms: number) =>
      new Promise<void>((resolve) => {
        setTimeout(resolve, ms)
      }))
  const start = now()
  const slices: number[] = []
  while (true) {
    const remaining = totalMs - (now() - start)
    if (!(remaining > 0)) break
    const slice = backoffSlice(remaining)
    await sleep(slice)
    slices.push(slice)
  }
  return { slices, elapsedMs: now() - start }
}

/** Default executor: never throws on missing binaries (ENOENT maps to `status: null`). */
function defaultExec(program: string, args: string[]): LaunchdExecAnswer {
  const answer = spawnSync(program, args, { encoding: 'utf8', timeout: 10_000 })
  return {
    status: answer.error === undefined ? answer.status : null,
    stdout: answer.stdout ?? '',
    stderr: answer.stderr ?? ''
  }
}

/** Creates a launchd Runner backed by an injectable `launchctl` executor and plist directory. */
export function createLaunchdRunner(options?: LaunchdRunnerOptions): LaunchdRunner {
  const exec = options?.exec ?? defaultExec
  const launchctl = options?.launchctl ?? 'launchctl'
  // SAFETY: `src/node-builtins.d.ts` declares `process` partially (env and platform only), while
  // Node really carries `getuid` on POSIX and omits it on Windows. The optional call below is the
  // invariant TypeScript cannot see: absent means "no uid", so the domain falls back to 501.
  const uid = (process as unknown as { getuid?: () => number }).getuid?.()
  const domain = options?.domain ?? `gui/${String(uid ?? 501)}`
  let resolvedPlistDir: string | undefined = options?.plistDir

  // Created lazily so importing the default runner leaves no empty temp folder behind.
  function ensurePlistDir(): string {
    if (resolvedPlistDir === undefined) {
      resolvedPlistDir = mkdtempSync(join(tmpdir(), 'video-studio-launchd-'))
    }
    return resolvedPlistDir
  }

  return {
    async start(job: LaunchdJob): Promise<LaunchdHandle> {
      const plistDir = ensurePlistDir()
      const spec: LaunchdSpec = {
        label: job.label,
        program: job.program,
        args: job.args,
        cwd: job.cwd,
        stdout: join(plistDir, `${job.label}.out.log`),
        stderr: join(plistDir, `${job.label}.err.log`)
      }
      const plist = writeLaunchdPlist(spec, plistDir)
      const answer = exec(launchctl, ['bootstrap', domain, plist.path])
      if (answer.status !== 0) {
        const detail = answer.stderr || answer.stdout || 'no output'
        throw new Error(`launchctl bootstrap refused ${job.label}: ${detail}`)
      }
      return {
        runnerId: job.label,
        tier: 'launchd',
        command: `launchctl kickstart ${domain}/${job.label}`,
        outputs: job.outputs,
        cwd: job.cwd,
        startedAt: new Date().toISOString(),
        plistPath: plist.path
      }
    },

    async poll(handle: LaunchdHandle, _options?: { waitCapMs?: number }): Promise<LaunchdSnapshot> {
      const answer = exec(launchctl, ['print', `${domain}/${handle.runnerId}`])
      if (answer.status !== 0) {
        return { phase: 'gone', tail: [answer.stderr || 'launchctl knows no such label'] }
      }
      const stdout = answer.stdout
      const lines = stdout.split('\n')
      const runningLine = lines.find((line) => /state\s*=\s*running/.test(line))
      if (runningLine !== undefined) {
        return { phase: 'running', tail: [runningLine.trim()] }
      }
      const exitedLine = lines.find((line) => /state\s*=\s*exited/.test(line))
      if (exitedLine !== undefined) {
        const exitMatch = /last exit status\s*=\s*(\d+)/.exec(stdout)
        if (exitMatch === null) {
          return { phase: 'gone', tail: [exitedLine.trim()] }
        }
        const code = Number(exitMatch[1])
        if (code === 0) {
          return { phase: 'succeeded', exitCode: 0, tail: [exitedLine.trim(), exitMatch[0].trim()] }
        }
        if (code === 4) {
          return {
            phase: 'pending',
            tail: [
              'exit 4 means the clock or the driver was untrustworthy: KeepAlive={SuccessfulExit:false} relaunches the Job.'
            ]
          }
        }
        return {
          phase: 'failed',
          exitCode: code,
          tail: [exitedLine.trim(), exitMatch[0].trim()],
          error: { kind: 'exit-code', message: `the Job exited ${String(code)}.` }
        }
      }
      // launchctl answered 0 with no recognized state line: do not falsely report success.
      const trimmed = stdout.trim()
      return { phase: 'running', tail: trimmed === '' ? [] : [trimmed] }
    },

    async cancel(handle: LaunchdHandle): Promise<void> {
      exec(launchctl, ['bootout', `${domain}/${handle.runnerId}`])
    },

    async recover(handle: LaunchdHandle): Promise<LaunchdHandle | null> {
      const answer = exec(launchctl, ['print', `${domain}/${handle.runnerId}`])
      return answer.status === 0 ? handle : null
    }
  }
}

/** The default launchd Runner instance backed by the system `launchctl`. */
export const launchdRunner: LaunchdRunner = createLaunchdRunner()
