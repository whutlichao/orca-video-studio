// Eight capability Ports behind three verbs (ADR-0005, Spec §4.3.1–§4.3.2). A Port is *what kind of
// work* a Stage needs — a script, a voice, a render — never *who* does it: the Provider behind it is
// a binding (a Program and its command line), which a Preset may swap without the kernel noticing.
//
// Only three things are public: `probe()` reports whether this Port can run here and, when it
// cannot, a readable `remedy`; `plan()` turns the Episode's inputs into Jobs and Gate ids, writing
// nothing and starting nothing; `run()` executes one Job through a Runner and answers with the
// Stage Run result. Everything else — which file a Port reads, how many Jobs a Shot table or a
// sentence count becomes, which flags its Provider's command line carries — is hidden behind them.
//
// The one boundary this module must never cross (Spec §4.7.3, ADR-0010): an external engine is
// reached by its **command line**, spelled out as text, and never by importing its internals.
// `render.mjs --page --from --to --fps --workers --out` and `rv.cjs show <id> --config <path>` are
// taken from the engine's published argument table; nothing here knows what runs behind them.
import type { JsonValue } from 'orca'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { readEpisode, type JsonObject } from './descriptor.ts'
import { commandLine, runnerFor, type RunnerHandle, type Tier } from './runner.ts'
import type { BlockReason, OutputRef, StageName } from './stages.ts'

/**
 * The eight Ports this ticket lands, in Stage flow order (Spec §4.3.2). `avatar-gpu` and its
 * `launchd` tier are M3-2's; a ninth name here would be a contract change, not a new feature.
 */
export const PORT_NAMES = [
  'script',
  'tts',
  'render',
  'audio-mix',
  'qa',
  'review-desk',
  'delivery',
  'hygiene'
] as const

export type PortName = (typeof PORT_NAMES)[number]

/**
 * The Stage each Port is 1:1 with (Spec §4.3.2). Stage names are the descriptor's contract and Port
 * names the kernel's, so the two are kept apart even though they pair up: only one of them may ever
 * change, and only by its own rule.
 */
const STAGE_OF_PORT: Record<PortName, StageName> = {
  script: 'script',
  tts: 'voice',
  render: 'render',
  'audio-mix': 'mix',
  qa: 'qa',
  'review-desk': 'review',
  delivery: 'delivery',
  hygiene: 'hygiene'
}

/** The artifact the mix Port writes; `qa`, `delivery` and the Preset's Gates all read it. */
const MIX_OUTPUT = 'audio/mix.wav'
/** The voice artifacts the mix Port folds in, in the order a person hears them. */
const VOICE_DIR = 'voice'
/** The rendering artifacts: one per Shot, named after the Shot. */
const RENDER_DIR = 'render'

/**
 * What a Provider is bound to: a Program, plus any second Program the same Provider drives (the
 * `qa` Port reads specs with `ffprobe` and loudness with `ffmpeg`). A binding is data — the Preset
 * writes it, this build defaults it — and it never carries an implementation (ADR-0005).
 */
export type ProviderBinding = {
  id: string
  /** The executable a Job runs; a bare name is resolved on PATH, an absolute path is used as given. */
  program: string
  /** Extra Programs this Provider drives, by the tool a Job names (`loudness`). */
  programs?: Record<string, string>
}

export type ProviderOverrides = Partial<Record<PortName, ProviderBinding>>

/** What `probe()` answers: available, or why not and what to do about it (Spec §4.3.2). */
export type ProbeAnswer =
  | { ok: true; port: PortName; provider: string; detail: string[] }
  | { ok: false; port: PortName; provider: string; reason: string; remedy: string }

/**
 * One unit of work a Provider can run (GLOSSARY, Job). It is a command line and the artifacts it
 * promises, Episode-relative and resolved against `cwd`: enough to run it, enough to print it for a
 * person on the manual tier, and enough to verify afterwards that it did what it said.
 */
export type Job = {
  id: string
  port: PortName
  stage: StageName
  /** One sentence a Queue Tab can show without running anything. */
  label: string
  program: string
  args: string[]
  cwd: string
  outputs: string[]
}

/**
 * One Gate a run will collect (Spec §4.4.1's `gates/` data). This module declares *which* Gates a
 * Port produces and in what unit; the *threshold* is the Preset's, which is why none appears here.
 */
export type GateSpec = { id: string; port: PortName; unit: string; severity: 'gate' | 'advisory' }

/** Everything a Port request may refuse with. All kebab-case, none naming an owner (ADR-0002). */
export type PortRefusalCode =
  | 'port-unknown'
  | 'episode-unreadable'
  | 'request-invalid'
  | 'version-required'
  | 'job-unknown'
  | 'no-jobs'
  | 'input-invalid'

export type PortRefusal = { code: PortRefusalCode; message: string }

/** The envelope every verb answers a refusal with, so `ok` is the one discriminator a caller reads. */
type Refused = { ok: false; error: PortRefusal }

export type PlanAnswer = { ok: true; port: PortName; tier: Tier; jobs: Job[]; gates: GateSpec[] } | Refused

/**
 * Spec §4.3.1's `StageRunResult`, in the shape the Stage machine stores: a `succeeded` run lists the
 * artifacts it produced and may carry metrics a Gate reads, a `failed` one names the kind of error,
 * and a `blocked` one says which wait and which predicate ends it — never free text.
 */
export type StageRunResult =
  | { state: 'succeeded'; fingerprint: string; outputs: OutputRef[]; metrics?: Record<string, number> }
  | { state: 'failed'; error: { kind: string; message: string } }
  | { state: 'blocked'; reason: BlockReason; unblockedBy: string }

/**
 * What `run()` answers: the Stage Run result plus what a Queue Tab and a person need — the Job it
 * ran, the Runner handle to keep or cancel, the command line as text, where the artifacts belong,
 * and the last lines the Job printed.
 */
export type RunAnswer =
  | {
      ok: true
      port: PortName
      job: Job
      result: StageRunResult
      handle: RunnerHandle
      command: string
      expectedOutputs: string[]
      tail: string[]
    }
  | Refused

export type ProbeInput = { dir: string; port: PortName; providers?: ProviderOverrides }

export type PlanInput = {
  dir: string
  port: PortName
  providers?: ProviderOverrides
  /** A Delivery's version is always named, never incremented (Spec §4.6.1). */
  version?: string
}

export type RunInput = PlanInput & {
  /** The fingerprint the Stage Run was planned under; the answer echoes it (Spec §4.3.1). */
  fingerprint: string
  /** Which of the Jobs `plan()` named; the first when omitted. */
  jobId?: string
  /** Overrides the Port's default tier (Spec §4.3.2's 默认 Runner 档). */
  tier?: Tier
  /** A Job that would overwrite a person's work needs this (the script template over a script). */
  force?: boolean
  /** A `poll` wait shorter than the inline cap: the tests take the same branch in milliseconds. */
  waitCapMs?: number
}

export type StartInput = {
  dir: string
  port: PortName
  providers?: ProviderOverrides
  /** A Delivery's version, named the same way `plan()` and `run()` take it (Spec §4.6.1). */
  version?: string
  /** Which of the Jobs `plan()` named; the first when omitted. */
  jobId?: string
  /** Overrides the Port's default tier (Spec §4.3.2's 默认 Runner 档). */
  tier?: Tier
}

export type StartAnswer = { ok: true; job: Job; handle: RunnerHandle; command: string } | Refused

/** The Episode folder a Port reads, as the descriptor declares it (ADR-0003's only door). */
type Opened = {
  ok: true
  dir: string
  slug: string
  paths: {
    script: string
    shots: string
    timeline: string | null
    assets: string | null
    review: string
    deliveries: string
  }
  settings: JsonObject
}

type OpenedAnswer = Opened | Refused

/** A Port's own answers, narrower than the request contract above. */
type ProbeFacts = { ok: true; detail: string[] } | { ok: false; reason: string; remedy: string }
type PortPlan = { ok: true; jobs: Job[]; gates: GateSpec[] }
type PlanOptions = { version?: string }

/**
 * One Port, as data plus four small verbs. This table is the whole kernel: the Stage a Port belongs
 * to, the tier its Jobs default to, its Gates, and the answers only it can give — what to install
 * when its Program is missing, what its Episode must hold, what its Provider itself must answer,
 * and how its input splits into Jobs. A Port with `avatar-gpu`'s extra needs (credentials, a
 * provider that bills) declares them in these same four places rather than in a second kernel.
 */
type PortSpec = {
  stage: StageName
  tier: Tier
  provider: ProviderBinding
  /** The Gates a run of this Port collects, without thresholds: those belong to the Preset. */
  gates: GateSpec[]
  /** What a person should do when this Port's Program is missing, in that Port's own terms. */
  remedy(program: string): string
  /** What else this Port needs before a Job can run: the template, the Shot table, the mix to read. */
  needs(episode: Opened): ProbeFacts
  /** What the bound Provider must answer beyond being installed (the Review Desk's own CLI does). */
  reach?(episode: Opened, provider: ProviderBinding): ProbeFacts
  /** How this input splits into Jobs. Pure: it reads the Episode and computes, nothing else. */
  jobs(episode: Opened, provider: ProviderBinding, options: PlanOptions): { ok: true; jobs: Job[] } | Refused
}

function refusal(code: PortRefusalCode, message: string): Refused {
  return { ok: false, error: { code, message } }
}

function isObject(value: JsonValue | undefined): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isFilledString(value: JsonValue | undefined): value is string {
  return typeof value === 'string' && value.trim() !== ''
}

/** A file's bytes, hashed without decoding them: a rendered artifact is not text. */
function sha256File(file: string): string {
  return createHash('sha256').update(readFileSync(file)).digest('hex')
}

function trimSlash(path: string): string {
  return path.replace(/\/+$/, '')
}

/** Byte order, so two machines list the same names the same way (no locale, no numeric surprise). */
function compareStrings(left: string, right: string): number {
  if (left < right) return -1
  if (left > right) return 1
  return 0
}

/** A directory's contents, in the order a person would list them; empty when it is not there. */
function listDirectory(path: string): string[] {
  if (!existsSync(path) || !statSync(path).isDirectory()) return []
  return readdirSync(path).sort(compareStrings)
}

/** The bytes under a path, which is how `hygiene` reports what it freed (Spec §4.3.2). */
function bytesUnder(path: string): number {
  if (!existsSync(path)) return 0
  const stat = statSync(path)
  if (!stat.isDirectory()) return stat.size
  let total = 0
  for (const name of readdirSync(path)) total += bytesUnder(join(path, name))
  return total
}

/** Splits a script into the sentences a voice Job is batched by (Spec §4.3.2: 每分句批次). */
function sentencesOf(text: string): string[] {
  return text
    .split(/(?<=[。！？!?…])|\n+/)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence !== '')
}

/** One setting a Port reads. Only scalars reach a descriptor, so the reader is this small. */
function settingOf(episode: Opened, key: string): JsonValue | undefined {
  return episode.settings[key]
}

function textSetting(episode: Opened, key: string, fallback: string): string {
  const value = settingOf(episode, key)
  return isFilledString(value) ? value.trim() : fallback
}

function numberSetting(episode: Opened, key: string, fallback: number): number {
  const value = settingOf(episode, key)
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) {
    return Number(value)
  }
  return fallback
}

/**
 * Reads the Episode through its descriptor and keeps the Episode folder inside this module: a Port
 * works with Episode-relative paths, so a Job's arguments mean the same thing to whoever runs them.
 */
function openEpisode(dir: string): OpenedAnswer {
  if (!isFilledString(dir)) return refusal('request-invalid', 'dir names the Episode folder to read.')
  const read = readEpisode(dir)
  if (!read.ok) return refusal('episode-unreadable', read.error.message)

  const paths = isObject(read.descriptor.paths) ? read.descriptor.paths : {}
  const declared = (key: string): string | null => {
    const value = paths[key]
    return isFilledString(value) ? trimSlash(value) : null
  }
  const script = declared('script')
  const shots = declared('shots')
  const deliveries = declared('deliveries')
  if (script === null || shots === null || deliveries === null) {
    return refusal(
      'episode-unreadable',
      'the descriptor must declare paths.script, paths.shots and paths.deliveries (Spec §4.1.1).'
    )
  }

  return {
    ok: true,
    dir: resolve(dir),
    slug: String(read.descriptor.slug),
    paths: {
      script,
      shots,
      timeline: declared('timeline'),
      assets: declared('assets'),
      review: declared('review') ?? 'review',
      deliveries
    },
    settings: isObject(read.descriptor.settings) ? read.descriptor.settings : {}
  }
}

/** One Job, with everything a Runner and a person need to run it or read it. */
function makeJob(
  episode: Opened,
  port: PortName,
  index: number,
  label: string,
  program: string,
  args: string[],
  outputs: string[]
): Job {
  return {
    id: `${port}.${String(index)}`,
    port,
    stage: STAGE_OF_PORT[port],
    label,
    program,
    args,
    cwd: episode.dir,
    outputs
  }
}

function gate(id: string, port: PortName, unit: string, severity: 'gate' | 'advisory' = 'gate'): GateSpec {
  return { id, port, unit, severity }
}

/** Which Program runs one Job: the Provider's own, or the one it drives for that tool. */
function programFor(provider: ProviderBinding, tool?: string): string {
  if (tool === undefined) return provider.program
  return provider.programs?.[tool] ?? provider.program
}

/**
 * Whether a Program is there at all. Availability is "it started": a usage error still proves the
 * binary exists, which is what `probe()` reports (Spec §4.3.2). A Program a Preset has not pointed
 * at anything is not available either, and says so without spawning.
 */
function startable(program: string): { ok: true } | { ok: false; reason: string } {
  if (program.trim() === '') {
    return { ok: false, reason: 'no Program is bound to this Port, so there is nothing to run.' }
  }
  const answer = spawnSync(program, ['--version'], { encoding: 'utf8', timeout: 2_000 })
  if (answer.error === undefined) return { ok: true }
  const code = answer.error.code ?? 'unknown'
  return { ok: false, reason: `${program} could not be started: asking it for --version failed with ${code}.` }
}

/** Every Program a Provider drives must be there: a Port with half its tools cannot run a Job. */
function probePrograms(provider: ProviderBinding): { ok: true; detail: string[] } | { ok: false; reason: string } {
  const detail: string[] = []
  for (const program of [provider.program, ...Object.values(provider.programs ?? {})]) {
    const answer = startable(program)
    if (!answer.ok) return { ok: false, reason: answer.reason }
    detail.push(`program ${program}`)
  }
  return { ok: true, detail }
}

/**
 * `probe()` assembled once for all eight Ports, in the order an answer is worth having: is the
 * Program there, does the Episode hold what this Port reads, and does the Provider itself answer
 * the one question only it can (the Review Desk's `status`, which is where 4736 is reported).
 * Each Port supplies the prose for its own failure, so a remedy names the tool a person must fix.
 */
function probeOf(spec: PortSpec, episode: Opened, provider: ProviderBinding): ProbeFacts {
  const programs = probePrograms(provider)
  if (!programs.ok) return { ok: false, reason: programs.reason, remedy: spec.remedy(provider.program) }
  const needed = spec.needs(episode)
  if (!needed.ok) return needed
  const reached: ProbeFacts = spec.reach === undefined ? { ok: true, detail: [] } : spec.reach(episode, provider)
  if (!reached.ok) return reached
  return { ok: true, detail: [...programs.detail, ...needed.detail, ...reached.detail] }
}

/**
 * `plan()` assembled once for all eight Ports: what the Episode must hold, then the Jobs this Port
 * splits it into, then the Gates its run will collect. Three callers share it — the Pipeline Tab's
 * plan, the queue's start and a run — so the Jobs a run executes are always the Jobs a plan named.
 */
function planOf(
  spec: PortSpec,
  episode: Opened,
  provider: ProviderBinding,
  options: PlanOptions
): PortPlan | Refused {
  const needed = spec.needs(episode)
  if (!needed.ok) return refusal('input-invalid', needed.reason)
  const planned = spec.jobs(episode, provider, options)
  if (!planned.ok) return planned
  return { ok: true, jobs: planned.jobs, gates: spec.gates }
}

/** The Job a caller named, or the first one; `undefined` when the name matches nothing. */
function pickJob(jobs: Job[], jobId: string | undefined): Job | undefined {
  if (jobId === undefined) return jobs[0]
  return jobs.find((candidate) => candidate.id === jobId)
}

/** Where the script Port stages its template from, until M1-6 loads a Preset's `templates/`. */
function templateOf(episode: Opened): string {
  return textSetting(episode, 'script.template', join('templates', 'script.md'))
}

/** The Shot table: ids and time intervals, the thing `render` turns into one Job per interval. */
type Shot = { id: string; from: string; to: string }

function shotsOf(episode: Opened): { ok: true; shots: Shot[] } | Refused {
  const file = join(episode.dir, episode.paths.shots)
  if (!existsSync(file)) {
    return refusal('input-invalid', `${episode.paths.shots} is not on disk: render needs the Shot table.`)
  }
  let parsed: JsonValue
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return refusal('input-invalid', `${episode.paths.shots} is not JSON, so it holds no Shot table.`)
  }
  // A Shot table is either the list itself or `{ shots: [...] }`; nothing else is one.
  let list: JsonValue | null = null
  if (Array.isArray(parsed)) list = parsed
  else if (isObject(parsed) && Array.isArray(parsed.shots)) list = parsed.shots
  if (list === null) return refusal('input-invalid', `${episode.paths.shots} must hold a list of Shots.`)

  const shots: Shot[] = []
  for (const entry of list) {
    if (!isObject(entry) || !isFilledString(entry.id)) {
      return refusal('input-invalid', 'every Shot needs a non-empty id.')
    }
    const seconds = (value: JsonValue | undefined): string | null => {
      if (typeof value === 'number' && Number.isFinite(value)) return String(value)
      if (isFilledString(value) && Number.isFinite(Number(value))) return String(Number(value))
      return null
    }
    const start = seconds(entry.from)
    const end = seconds(entry.to)
    if (start === null || end === null) {
      return refusal('input-invalid', `Shot ${entry.id} needs numeric from and to seconds.`)
    }
    shots.push({ id: entry.id, from: start, to: end })
  }
  return { ok: true, shots }
}

/** One Note, as the Review Desk's queue declares it (`review/queue.jsonl`, Spec §4.8.3). */
type Note = { id: string }

function notesOf(episode: Opened): Note[] {
  const file = join(episode.dir, episode.paths.review, 'queue.jsonl')
  if (!existsSync(file)) return []
  const notes: Note[] = []
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (line.trim() === '') continue
    try {
      const parsed: JsonValue = JSON.parse(line)
      if (isObject(parsed) && isFilledString(parsed.id)) notes.push({ id: parsed.id })
    } catch {
      // A line that is not JSON is not a Note: the Review Desk owns that file, not this reader.
    }
  }
  return notes
}

/** The audio tracks the mix Port folds together: the voice artifacts, then any named track. */
function mixInputs(episode: Opened): string[] {
  const voice = listDirectory(join(episode.dir, VOICE_DIR))
    .filter((name) => name.endsWith('.mp3'))
    .map((name) => `${VOICE_DIR}/${name}`)
  if (voice.length > 0) return voice
  const named = textSetting(episode, 'mix.audio', '')
  return named !== '' && existsSync(join(episode.dir, named)) ? [named] : []
}

/** The artifacts a Delivery publishes, in a stable order: renders, then the mix, then the script. */
function deliveryArtifacts(episode: Opened): string[] {
  const artifacts = [
    ...listDirectory(join(episode.dir, RENDER_DIR))
      .filter((name) => name.endsWith('.mp4'))
      .map((name) => `${RENDER_DIR}/${name}`),
    MIX_OUTPUT,
    episode.paths.script
  ]
  return artifacts.filter((relative) => existsSync(join(episode.dir, relative)))
}

/** `deliveries` with the trailing slash the descriptor may or may not carry. */
function deliveryRoot(episode: Opened): string {
  return `${trimSlash(episode.paths.deliveries)}/`
}

/**
 * The cleanup classes `hygiene` knows (Spec §4.3.2: 每类清理). Each is a cache a rerun can rebuild,
 * which is why deleting one is safe; the Delivery directories are deliberately not on this list.
 */
function hygieneClasses(episode: Opened): { id: string; path: string }[] {
  return [
    { id: 'frame-caches', path: '.cache' },
    { id: 'delivery-tmp', path: `${trimSlash(episode.paths.deliveries)}/tmp` },
    { id: 'review-tmp', path: `${trimSlash(episode.paths.review)}/tmp` }
  ]
}

function escapeForRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * Whether `hygiene` must refuse a path: a Delivery version is immutable (GLOSSARY, Delivery), the
 * descriptor and the Episode itself are not caches, and neither is a path outside the Episode.
 * Spec §4.8.2's "任何情况下不改写 deliveries/vN" is the same rule seen from the cleanup side.
 */
function isProtectedPath(episode: Opened, relative: string): boolean {
  const clean = trimSlash(relative)
  if (clean === '' || clean === '.' || clean === '..') return true
  if (clean === 'episode.video.json') return true
  if (clean.startsWith('..')) return true
  const deliveries = trimSlash(episode.paths.deliveries)
  if (clean === deliveries) return true
  return new RegExp(`^${escapeForRegExp(deliveries)}/v[0-9]+(?:/|$)`).test(clean)
}

/**
 * The script Port: one Job per Episode, staging the Preset's template as the Episode's script
 * (Spec §4.3.2's 每 Episode 一个). It never edits a script a person wrote — that is what `force` is
 * for — and it reads the template's availability as part of what it needs.
 */
const scriptPort: PortSpec = {
  stage: 'script',
  tier: 'inline',
  provider: { id: 'preset-template', program: 'cp' },
  gates: [gate('script.requiredSections', 'script', 'count')],
  remedy: (program) =>
    `Install ${program} (the script Port only stages a template) or bind another script Provider in the Preset; a replacement must take the same two-argument command line.`,
  needs(episode) {
    const template = templateOf(episode)
    if (!existsSync(join(episode.dir, template))) {
      return {
        ok: false,
        reason: `the script template ${template} is not in this Episode.`,
        remedy: `Stage the Preset's template at ${template}, or point settings["script.template"] at the template this Episode uses.`
      }
    }
    return { ok: true, detail: [`template ${template}`] }
  },
  jobs(episode, provider) {
    const template = templateOf(episode)
    const script = episode.paths.script
    return {
      ok: true,
      jobs: [
        makeJob(
          episode,
          'script',
          1,
          `stage ${template} as ${script}`,
          provider.program,
          [template, script],
          [script]
        )
      ]
    }
  }
}

/**
 * The tts Port: one Job per sentence batch (Spec §4.3.2's 每分句批次), so a long script is voiced in
 * pieces a failed run can resume instead of one Job that loses everything.
 */
const ttsPort: PortSpec = {
  stage: 'voice',
  tier: 'inline',
  provider: { id: 'edge-tts', program: 'edge-tts' },
  gates: [gate('voice.audio', 'tts', 'duration-s')],
  remedy: (program) =>
    `Install ${program} (pip install edge-tts) or bind another tts Provider in the Preset; a Provider that needs credentials reports blocked{owner-credential} instead of failing here.`,
  needs(episode) {
    if (!existsSync(join(episode.dir, episode.paths.script))) {
      return {
        ok: false,
        reason: `the script at ${episode.paths.script} is not on disk, so there are no sentences to voice.`,
        remedy: `Run the script Stage first (it stages the template as ${episode.paths.script}), or write the script by hand, then ask voice again.`
      }
    }
    return { ok: true, detail: [`script ${episode.paths.script}`] }
  },
  jobs(episode, provider) {
    const sentences = sentencesOf(readFileSync(join(episode.dir, episode.paths.script), 'utf8'))
    if (sentences.length === 0) {
      return refusal('input-invalid', `${episode.paths.script} holds no sentences: nothing to voice.`)
    }

    const voice = textSetting(episode, 'tts.voice', 'zh-CN-XiaoxiaoNeural')
    const rate = textSetting(episode, 'tts.rate', '+0%')
    const batch = Math.max(1, numberSetting(episode, 'tts.batch', 12))
    const jobs: Job[] = []
    for (let start = 0; start < sentences.length; start += batch) {
      const index = jobs.length + 1
      const end = Math.min(start + batch, sentences.length)
      const output = `${VOICE_DIR}/batch-${String(index).padStart(2, '0')}.mp3`
      const args = [
        '--voice',
        voice,
        '--rate',
        rate,
        '--write-media',
        output,
        '--text',
        sentences.slice(start, end).join('')
      ]
      jobs.push(
        makeJob(episode, 'tts', index, `voice sentences ${String(start + 1)}–${String(end)}`, provider.program, args, [
          output
        ])
      )
    }
    return { ok: true, jobs }
  }
}

/**
 * The render Port: one Job per Shot interval, calling the engine's published argument table
 * (Spec §4.7.3) — `--page --from --to --fps --workers --out` — and nothing else of it.
 */
const renderPort: PortSpec = {
  stage: 'render',
  tier: 'inline',
  provider: { id: 'engine-cli', program: '' },
  gates: [gate('render.shots', 'render', 'count')],
  remedy: () =>
    `Point settings["render.program"] at the engine's render.mjs, or bind another render Provider in the Preset; this plugin never guesses an engine path (Spec §4.7.3).`,
  needs(episode) {
    const page = episode.paths.timeline
    if (page === null) {
      return {
        ok: false,
        reason: 'this Episode declares no paths.timeline, so render has no page to render.',
        remedy: `Add paths.timeline to the descriptor (the rendering entry page), or bind a render Provider that takes its page another way.`
      }
    }
    if (!existsSync(join(episode.dir, page))) {
      return {
        ok: false,
        reason: `the rendering entry page ${page} is not on disk.`,
        remedy: `Write the rendering entry page at ${page} (paths.timeline), or fix the descriptor so it names the page this Episode renders.`
      }
    }
    return { ok: true, detail: [`page ${page}`] }
  },
  jobs(episode, provider) {
    const page = episode.paths.timeline
    if (page === null) {
      return refusal('input-invalid', 'render had no page to render: the Episode declares no paths.timeline.')
    }
    const shots = shotsOf(episode)
    if (!shots.ok) return shots
    const fps = numberSetting(episode, 'render.fps', 30)
    const workers = Math.max(1, numberSetting(episode, 'render.workers', 4))

    const jobs = shots.shots.map((shot, index) => {
      const output = `${RENDER_DIR}/${shot.id}.mp4`
      const args = [
        '--page',
        page,
        '--from',
        shot.from,
        '--to',
        shot.to,
        '--fps',
        String(fps),
        '--workers',
        String(workers),
        '--out',
        output
      ]
      return makeJob(episode, 'render', index + 1, `render ${shot.id} ${shot.from}–${shot.to}s`, provider.program, args, [
        output
      ])
    })
    return { ok: true, jobs }
  }
}

/**
 * The audio-mix Port: one Job per Episode (Spec §4.3.2), ffmpeg's own argument table, and the
 * loudness target from settings rather than from a constant (Spec §4.3.5: 配置项 + Gate).
 */
const audioMixPort: PortSpec = {
  stage: 'mix',
  tier: 'inline',
  provider: { id: 'ffmpeg-cli', program: 'ffmpeg' },
  gates: [gate('mix.lufs', 'audio-mix', 'LUFS'), gate('mix.truePeak', 'audio-mix', 'dBTP')],
  remedy: (program) =>
    `Install ${program} (brew install ffmpeg) or bind another audio-mix Provider in the Preset; the Job's command line is the contract, so a replacement must take it as it is.`,
  needs(episode) {
    const inputs = mixInputs(episode)
    if (inputs.length === 0) {
      return {
        ok: false,
        reason: `no audio track is readable: ${VOICE_DIR}/ is empty and settings["mix.audio"] names nothing on disk.`,
        remedy: `Run the voice Stage first, or point settings["mix.audio"] at the track this Episode mixes.`
      }
    }
    return { ok: true, detail: [`inputs ${inputs.join(', ')}`] }
  },
  jobs(episode, provider) {
    const inputs = mixInputs(episode)
    if (inputs.length === 0) {
      return refusal(
        'input-invalid',
        'no audio track is readable: run the voice Stage first, or set settings["mix.audio"].'
      )
    }
    const lufs = numberSetting(episode, 'mix.lufs', -14.5)
    const target = `loudnorm=I=${String(lufs)}:TP=-1:LRA=11`
    const chain = inputs.length === 1 ? target : `concat=n=${String(inputs.length)}:v=0:a=1,${target}`
    const args = ['-y']
    for (const input of inputs) args.push('-i', input)
    args.push('-filter_complex', chain, '-ar', '48000', '-ac', '2', MIX_OUTPUT)
    return {
      ok: true,
      jobs: [
        makeJob(episode, 'audio-mix', 1, `mix ${String(inputs.length)} track(s) to ${MIX_OUTPUT}`, provider.program, args, [
          MIX_OUTPUT
        ])
      ]
    }
  }
}

/**
 * The qa Port: one Job per Gate group (Spec §4.3.2) — stream specs read by `ffprobe`, loudness and
 * true peak measured by `ffmpeg`. Frame-diff scanning is the plugin's own code (ADR-0010), so it
 * costs no Job and appears as a Gate only.
 */
const qaPort: PortSpec = {
  stage: 'qa',
  tier: 'inline',
  provider: { id: 'capture-cli', program: 'ffprobe', programs: { loudness: 'ffmpeg' } },
  gates: [
    gate('qa.specs', 'qa', 'count'),
    gate('qa.lufs', 'qa', 'LUFS'),
    gate('qa.truePeak', 'qa', 'dBTP'),
    gate('qa.frameDiff', 'qa', 'ratio')
  ],
  remedy: (program) =>
    `Install ${program} and ffmpeg (brew install ffmpeg) or bind another qa Provider in the Preset; a qa Provider names every Program it drives.`,
  needs(episode) {
    const target = textSetting(episode, 'qa.target', MIX_OUTPUT)
    if (!existsSync(join(episode.dir, target))) {
      return {
        ok: false,
        reason: `the artifact qa reads (${target}) is not on disk yet.`,
        remedy: `Run the mix Stage first, or point settings["qa.target"] at the artifact this Episode checks.`
      }
    }
    return { ok: true, detail: [`target ${target}`] }
  },
  jobs(episode, provider) {
    const target = textSetting(episode, 'qa.target', MIX_OUTPUT)
    const specsArgs = ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', target]
    const loudnessArgs = [
      '-hide_banner',
      '-nostats',
      '-i',
      target,
      '-af',
      'loudnorm=print_format=json',
      '-f',
      'null',
      '-'
    ]
    return {
      ok: true,
      jobs: [
        makeJob(episode, 'qa', 1, `read ${target}'s stream specs`, provider.program, specsArgs, []),
        makeJob(episode, 'qa', 2, `measure ${target}'s loudness`, programFor(provider, 'loudness'), loudnessArgs, [])
      ]
    }
  }
}

/**
 * The review-desk Port: one Job per Note, on the manual tier by default (Spec §4.3.2) — a person
 * reads the desk, and the plugin only puts the `rv.cjs` command in their hands. Its `reach` asks
 * the desk's own CLI for `status`, which is how the worker — never the plugin frame — learns
 * whether 4736 answers (Spec §4.3.2).
 */
const reviewDeskPort: PortSpec = {
  stage: 'review',
  tier: 'manual',
  provider: { id: 'engine-cli', program: '' },
  gates: [gate('review.notesOpen', 'review-desk', 'count', 'advisory')],
  remedy: () =>
    `Point settings["review-desk.program"] at the engine's rv.cjs, or bind another review-desk Provider in the Preset; this plugin never guesses an engine path (Spec §4.7.3).`,
  needs(episode) {
    if (!existsSync(join(episode.dir, episode.paths.review))) {
      return {
        ok: false,
        reason: `the Review Desk folder ${episode.paths.review} is not in this Episode.`,
        remedy: `Open the Review Desk once (rv.cjs init writes ${episode.paths.review}) or let the review Stage run, then ask the desk Port again.`
      }
    }
    return { ok: true, detail: [`desk ${episode.paths.review}`] }
  },
  reach(episode, provider) {
    const config = join(episode.dir, episode.paths.review, 'config.json')
    const answer = spawnSync(provider.program, ['status', '--config', config], { encoding: 'utf8', timeout: 5_000 })
    if (answer.error === undefined && answer.status === 0) {
      return { ok: true, detail: ['the Review Desk CLI answered status'] }
    }
    let why = `answered ${String(answer.status)}`
    if (answer.error !== undefined) why = `could not be started (${answer.error.code ?? 'unknown'})`
    return {
      ok: false,
      reason: `the Review Desk CLI's status ${why}, so 127.0.0.1:4736 is not reachable from this worker.`,
      remedy: `Start the Review Desk on 127.0.0.1:4736 (rv.cjs init), or point settings["review-desk.program"] at the rv.cjs this Episode uses.`
    }
  },
  jobs(episode, provider) {
    const config = join(episode.paths.review, 'config.json')
    const jobs = notesOf(episode).map((note, index) =>
      makeJob(episode, 'review-desk', index + 1, `show Note ${note.id}`, provider.program, ['show', note.id, '--config', config], [])
    )
    return { ok: true, jobs }
  }
}

/**
 * The delivery Port: one Job per version (Spec §4.3.2), and the version is always named by the
 * caller — never incremented here (Spec §4.6.1). The Job copies the Episode's artifacts into
 * `deliveries/<version>/`, a directory that must not already hold a Delivery.
 */
const deliveryPort: PortSpec = {
  stage: 'delivery',
  tier: 'inline',
  provider: { id: 'copy-cli', program: 'cp' },
  gates: [gate('delivery.files', 'delivery', 'count')],
  remedy: (program) =>
    `Install ${program} or bind another delivery Provider in the Preset; the Job copies the Episode's artifacts into a version folder and nothing else.`,
  needs(episode) {
    const artifacts = deliveryArtifacts(episode)
    if (artifacts.length === 0) {
      return {
        ok: false,
        reason: `nothing is on disk to deliver: neither ${RENDER_DIR}/, ${MIX_OUTPUT} nor ${episode.paths.script}.`,
        remedy: `Run render and mix first: a Delivery only ever copies artifacts that already exist.`
      }
    }
    return { ok: true, detail: [`artifacts ${artifacts.join(', ')}`] }
  },
  jobs(episode, provider, options) {
    const version = options.version
    if (!isFilledString(version)) {
      return refusal(
        'version-required',
        'a Delivery version is always named by a person (Spec §4.6.1): pass version "vN", never an increment.'
      )
    }
    if (!/^v[1-9][0-9]*$/.test(version)) {
      return refusal('request-invalid', `${version} is not a Delivery version: Spec §4.6.1 names them v1, v2, …`)
    }
    const artifacts = deliveryArtifacts(episode)
    const dest = `${deliveryRoot(episode)}${version}/`
    return {
      ok: true,
      jobs: [
        makeJob(
          episode,
          'delivery',
          1,
          `publish ${version}`,
          provider.program,
          ['-R', ...artifacts, dest],
          artifacts.map((artifact) => `${dest}${basename(artifact)}`)
        )
      ]
    }
  }
}

/**
 * The hygiene Port: one Job per cleanup class (Spec §4.3.2), each deleting a cache a rerun can
 * rebuild. A Delivery version, the descriptor and the Episode itself are refused before a Job is
 * ever planned (Spec §4.8.2, GLOSSARY's Delivery).
 */
const hygienePort: PortSpec = {
  stage: 'hygiene',
  tier: 'inline',
  provider: { id: 'rm-cli', program: 'rm' },
  gates: [gate('hygiene.freedBytes', 'hygiene', 'bytes', 'advisory')],
  remedy: (program) =>
    `Install ${program} (coreutils) or bind another hygiene Provider in the Preset; a hygiene Provider only deletes the cache classes this Episode names.`,
  needs(episode) {
    for (const entry of hygieneClasses(episode)) {
      if (isProtectedPath(episode, entry.path)) {
        return {
          ok: false,
          reason: `the cleanup class ${entry.id} names ${entry.path}, which is protected.`,
          remedy: `Point the cleanup class at a cache this Episode can rebuild: a Delivery version and the descriptor are never deleted.`
        }
      }
    }
    return { ok: true, detail: [`classes ${hygieneClasses(episode).map((entry) => entry.id).join(', ')}`] }
  },
  jobs(episode, provider) {
    const classes = hygieneClasses(episode).filter((entry) => existsSync(join(episode.dir, entry.path)))
    const jobs: Job[] = []
    for (const entry of classes) {
      if (isProtectedPath(episode, entry.path)) {
        return refusal(
          'input-invalid',
          `${entry.path} is a protected path: hygiene never deletes a Delivery version, the descriptor or the Episode itself.`
        )
      }
      jobs.push(makeJob(episode, 'hygiene', jobs.length + 1, `clear ${entry.id}`, provider.program, ['-rf', entry.path], []))
    }
    return { ok: true, jobs }
  }
}

/** The eight Ports, by name. Every Port answers the same three verbs, whatever runs behind it. */
const PORT_SPECS: Record<PortName, PortSpec> = {
  script: scriptPort,
  tts: ttsPort,
  render: renderPort,
  'audio-mix': audioMixPort,
  qa: qaPort,
  'review-desk': reviewDeskPort,
  delivery: deliveryPort,
  hygiene: hygienePort
}

function knownPort(port: PortName): { ok: true } | Refused {
  if ((PORT_NAMES as readonly string[]).includes(port)) return { ok: true }
  return refusal('port-unknown', `${String(port)} is not one of the eight Ports this build ships (Spec §4.3.2).`)
}

/**
 * Which Provider is bound to a Port right now: the caller's binding first (a Preset's, or a test's
 * fake), then what the Episode's own settings say, then this build's default. Reading it here keeps
 * the Provider out of every Job builder, which is the whole point of naming Ports by capability.
 */
function providerOf(episode: Opened, port: PortName, overrides: ProviderOverrides | undefined): ProviderBinding {
  const override = overrides?.[port]
  if (override !== undefined) {
    return override.programs === undefined
      ? { id: override.id, program: override.program }
      : { id: override.id, program: override.program, programs: override.programs }
  }
  const base = PORT_SPECS[port].provider
  const binding: ProviderBinding = { id: base.id, program: textSetting(episode, `${port}.program`, base.program) }
  if (base.programs !== undefined) {
    const programs: Record<string, string> = {}
    for (const [tool, fallback] of Object.entries(base.programs)) {
      programs[tool] = textSetting(episode, `${port}.${tool}`, fallback)
    }
    binding.programs = programs
  }
  return binding
}

/** Spec §4.3.2's `probe()`: can this Port run here, and if not, why and what fixes it. */
export async function probePort(input: ProbeInput): Promise<ProbeAnswer> {
  const known = knownPort(input.port)
  if (!known.ok) {
    return {
      ok: false,
      port: input.port,
      provider: '',
      reason: known.error.message,
      remedy: `Ask for one of the eight Ports: ${PORT_NAMES.join(', ')}.`
    }
  }
  const opened = openEpisode(input.dir)
  if (!opened.ok) {
    return {
      ok: false,
      port: input.port,
      provider: '',
      reason: opened.error.message,
      remedy:
        'Fix the Episode descriptor first (descriptor.migrate, or a valid episode.video.json): every Port reads it.'
    }
  }

  const spec = PORT_SPECS[input.port]
  const provider = providerOf(opened, input.port, input.providers)
  const facts = probeOf(spec, opened, provider)
  return facts.ok
    ? { ok: true, port: input.port, provider: provider.id, detail: facts.detail }
    : { ok: false, port: input.port, provider: provider.id, reason: facts.reason, remedy: facts.remedy }
}

/** Spec §4.3.2's `plan()`: what running this Port would need, computed without writing anything. */
export async function planPort(input: PlanInput): Promise<PlanAnswer> {
  const known = knownPort(input.port)
  if (!known.ok) return known
  const opened = openEpisode(input.dir)
  if (!opened.ok) return opened

  const spec = PORT_SPECS[input.port]
  const provider = providerOf(opened, input.port, input.providers)
  const planned = planOf(spec, opened, provider, { version: input.version })
  if (!planned.ok) return planned
  return { ok: true, port: input.port, tier: spec.tier, jobs: planned.jobs, gates: planned.gates }
}

/** What has to happen before a Job may start, and what it costs afterwards. */
type Prepared = { ok: true; metrics?: Record<string, number> } | { ok: false; result: StageRunResult }

/**
 * The few per-Port steps that are neither the Runner's business nor the Stage machine's: refusing to
 * stage a template over a script a person wrote, creating a Delivery's empty version folder while
 * refusing to write into one that already holds a Delivery, and measuring what a cleanup will free.
 */
function prepare(job: Job, episode: Opened, input: RunInput): Prepared {
  switch (job.port) {
    case 'script': {
      if (existsSync(join(episode.dir, episode.paths.script)) && input.force !== true) {
        return {
          ok: false,
          result: {
            state: 'failed',
            error: {
              kind: 'would-overwrite',
              message: `${episode.paths.script} already holds a script: pass force to stage the template over it, or keep the script a person wrote.`
            }
          }
        }
      }
      return { ok: true }
    }
    case 'delivery': {
      const dest = dirname(job.outputs[0])
      const destination = join(episode.dir, dest)
      if (existsSync(destination) && listDirectory(destination).length > 0) {
        return {
          ok: false,
          result: {
            state: 'failed',
            error: {
              kind: 'delivery-exists',
              message: `${dest} already holds a Delivery, and a Delivery is never rewritten (GLOSSARY): publish another version.`
            }
          }
        }
      }
      // A Delivery's folder must exist for `cp -R <src>… <dest>/` to copy into; an empty one is not
      // a Delivery yet, so creating it is not a publish.
      mkdirSync(destination, { recursive: true })
      return { ok: true }
    }
    case 'hygiene': {
      const target = job.args[job.args.length - 1]
      if (isProtectedPath(episode, target)) {
        return {
          ok: false,
          result: {
            state: 'failed',
            error: {
              kind: 'protected-path',
              message: `${target} is a protected path: hygiene never deletes a Delivery version, the descriptor or the Episode itself.`
            }
          }
        }
      }
      return { ok: true, metrics: { removedBytes: bytesUnder(join(episode.dir, target)) } }
    }
    default:
      return { ok: true }
  }
}

/** What a Runner snapshot means for a Stage Run (Spec §4.3.1's three results). */
function toResult(
  job: Job,
  episode: Opened,
  snapshot: { phase: string; error?: { kind: string; message: string } },
  fingerprint: string,
  prepared: Prepared
): StageRunResult {
  switch (snapshot.phase) {
    case 'succeeded': {
      const outputs: OutputRef[] = []
      for (const relative of job.outputs) {
        const file = join(episode.dir, relative)
        if (!existsSync(file)) {
          return {
            state: 'failed',
            error: {
              kind: 'missing-output',
              message: `${relative} is not on disk though the Job exited 0: the Provider did not do what its Job promised.`
            }
          }
        }
        outputs.push({ path: relative, bytes: statSync(file).size, sha256: sha256File(file) })
      }
      const metrics = prepared.ok ? prepared.metrics : undefined
      return metrics === undefined
        ? { state: 'succeeded', fingerprint, outputs }
        : { state: 'succeeded', fingerprint, outputs, metrics }
    }
    case 'gone':
      return {
        state: 'failed',
        error: {
          kind: 'interrupted',
          message: `${snapshot.error?.message ?? 'the run disappeared.'} It may still be running outside: confirm it by hand with the manual tier before running it again (Spec §4.2.3 rule 3).`
        }
      }
    case 'failed':
      return {
        state: 'failed',
        error: snapshot.error ?? { kind: 'exit-code', message: 'the Job failed without saying why.' }
      }
    // A manual Job (or an inline one still inside its cap) has not answered yet: it is waiting for
    // a person, which is `blocked`, not `failed` (Spec §4.2.1).
    default:
      return { state: 'blocked', reason: 'human-review', unblockedBy: 'manual.job.completed' }
  }
}

/**
 * Spec §4.3.1's `run()`: one Job, through whichever tier the caller names, and the Stage Run result
 * it produced. The Job is looked up in the plan for this input rather than trusted from the caller,
 * so a forged Job — one whose outputs are outside the Episode, say — never reaches a Runner.
 *
 * Cancelling a run that is already going is `runner.cancel`, not a second `run`: the queue owns the
 * handle for as long as the Job lives (M1-4), and a closed panel cancels through it.
 */
export async function runPort(input: RunInput): Promise<RunAnswer> {
  const known = knownPort(input.port)
  if (!known.ok) return known
  if (!isFilledString(input.fingerprint)) {
    return refusal(
      'request-invalid',
      "fingerprint is the Stage Run's own: pass the one stage.plan answered (Spec §4.3.1)."
    )
  }
  if (input.tier !== undefined && input.tier !== 'inline' && input.tier !== 'manual') {
    return refusal('request-invalid', `tier is inline or manual (Spec §4.3.3), not ${String(input.tier)}.`)
  }
  const opened = openEpisode(input.dir)
  if (!opened.ok) return opened

  const spec = PORT_SPECS[input.port]
  const provider = providerOf(opened, input.port, input.providers)
  const planned = planOf(spec, opened, provider, { version: input.version })
  if (!planned.ok) return planned
  if (planned.jobs.length === 0) {
    return refusal('no-jobs', `${input.port} plans no Job for this Episode, so there is nothing to run.`)
  }

  const wanted = pickJob(planned.jobs, input.jobId)
  if (wanted === undefined) {
    return refusal(
      'job-unknown',
      `${String(input.jobId)} is not one of the ${input.port} Jobs this plan names (${planned.jobs.map((job) => job.id).join(', ')}).`
    )
  }

  const prepared = prepare(wanted, opened, input)
  const expectedOutputs = wanted.outputs.map((relative) => resolve(opened.dir, relative))
  if (!prepared.ok) {
    return {
      ok: true,
      port: input.port,
      job: wanted,
      result: prepared.result,
      handle: {
        runnerId: 'not-started',
        tier: input.tier ?? spec.tier,
        command: commandLine(wanted),
        outputs: wanted.outputs,
        cwd: wanted.cwd,
        startedAt: new Date().toISOString()
      },
      command: commandLine(wanted),
      expectedOutputs,
      tail: [prepared.result.state === 'failed' ? prepared.result.error.message : 'nothing ran']
    }
  }

  const tier = input.tier ?? spec.tier
  const runner = runnerFor(tier)
  let handle: RunnerHandle
  try {
    handle = await runner.start(wanted)
  } catch (error) {
    return refusal('request-invalid', error instanceof Error ? error.message : String(error))
  }
  const snapshot = await runner.poll(handle, { waitCapMs: input.waitCapMs })
  return {
    ok: true,
    port: input.port,
    job: wanted,
    result: toResult(wanted, opened, snapshot, input.fingerprint, prepared),
    handle,
    command: handle.command,
    expectedOutputs,
    tail: snapshot.tail
  }
}

/**
 * The queue's first step (M1-4's order): start one Job and hand back the handle a Stage Run records
 * as `runnerId`. Nothing is written and no Stage is touched — a Stage is marked `running` by
 * `stage.run`, with this handle's id, so a restart has something to ask `runner.recover` about.
 *
 * `runPort` is the door for one Job start to finish; this one is for a caller that wants the handle
 * while the Job is still going, which is what a queue needs and what Spec §4.2.3 rule 3 recovers.
 */
export async function startRunner(input: StartInput): Promise<StartAnswer> {
  const known = knownPort(input.port)
  if (!known.ok) return known
  if (input.tier !== undefined && input.tier !== 'inline' && input.tier !== 'manual') {
    return refusal('request-invalid', `tier is inline or manual (Spec §4.3.3), not ${String(input.tier)}.`)
  }
  const opened = openEpisode(input.dir)
  if (!opened.ok) return opened

  const spec = PORT_SPECS[input.port]
  const provider = providerOf(opened, input.port, input.providers)
  const planned = planOf(spec, opened, provider, { version: input.version })
  if (!planned.ok) return planned
  if (planned.jobs.length === 0) {
    return refusal('no-jobs', `${input.port} plans no Job for this Episode, so there is nothing to start.`)
  }
  const job = pickJob(planned.jobs, input.jobId)
  if (job === undefined) {
    return refusal(
      'job-unknown',
      `${String(input.jobId)} is not one of the ${input.port} Jobs this plan names (${planned.jobs.map((candidate) => candidate.id).join(', ')}).`
    )
  }

  const tier = input.tier ?? spec.tier
  try {
    const handle = await runnerFor(tier).start(job)
    return { ok: true, job, handle, command: handle.command }
  } catch (error) {
    return refusal('request-invalid', error instanceof Error ? error.message : String(error))
  }
}
