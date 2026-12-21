// The seven-state Stage machine (ADR-0004, Spec §4.2) behind five requests, and the Episodes it
// reads are only ever reached through their descriptor (ADR-0003), so this module never names a
// file of its own. Hidden behind these requests: which of the seven states a Stage may enter from
// which, that `blocked` and `failed` are different things with different required fields, that
// `stale` keeps the last good run instead of clearing the row, how a Stage's input fingerprint is
// assembled from four parts, and where the nine-row table is kept so a worker restart resumes it.
//
// Where a resumed Episode picks up is not decided here: Spec §4.2.3 rule 2's "earliest pending,
// failed or stale Stage" is a queue decision (M1-4/#9), and it is safe because planning a Stage
// that already holds its fingerprint's run answers `noop` instead of starting a second one.
//
// Read discipline (Spec §4.6.1: `stage.status` has no side effect, `stage.plan` is a pure
// calculation): `stage.status` and `stage.plan` answer what is true now without writing. Only the
// three requests that record an event write: a run starting, a run answering, and a restart asking
// whether the run it left behind is still anybody's. A read never repairs the Episode, so the
// Pipeline Tab may ask on every open; the next write carries the drift it derived into the file.
import type { JsonValue } from 'orca'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { readEpisode, writeEpisode, type JsonObject } from './descriptor.ts'

/**
 * The nine Stages in flow order (Spec §4.3.2). A Stage name goes into the descriptor and is
 * contract: a Preset may swap the Provider behind a Stage, never the Stage's name.
 */
export const STAGE_ORDER = [
  'script',
  'voice',
  'lip-sync',
  'render',
  'mix',
  'qa',
  'review',
  'delivery',
  'hygiene'
] as const

export type StageName = (typeof STAGE_ORDER)[number]

/** The Port each Stage binds (Spec §4.3.2). Port names are the kernel's contract, Stage names the
 *  descriptor's; the two are 1:1 and never merged, because only one of them may ever change. */
const STAGE_PORT: Record<StageName, string> = {
  script: 'script',
  voice: 'tts',
  'lip-sync': 'avatar-gpu',
  render: 'render',
  mix: 'audio-mix',
  qa: 'qa',
  review: 'review-desk',
  delivery: 'delivery',
  hygiene: 'hygiene'
}

/** A `paths.*` key that names a file, so the only kind of path a fingerprint can be taken of. */
type DescriptorFileKey = 'script' | 'shots' | 'timeline' | 'assets'

/**
 * The input files each Stage reads (Spec §4.2.2: 输入取 `paths.*` 引用, 内容哈希). Only files:
 * `paths.review` and `paths.deliveries` name folders, and a folder is not a fingerprint input. A
 * Stage's set is the subset the descriptor declares, so an Episode that omits `paths.timeline`
 * gives `render` two inputs rather than a missing one.
 */
const STAGE_INPUTS: Record<StageName, readonly DescriptorFileKey[]> = {
  // Nothing in the Episode feeds the script: it is written from the Preset's template.
  script: [],
  voice: ['script'],
  'lip-sync': ['shots'],
  render: ['script', 'shots', 'timeline'],
  mix: ['timeline', 'assets'],
  qa: ['timeline', 'assets'],
  review: ['shots'],
  delivery: ['timeline', 'assets'],
  // Cleaning caches reads no Episode file, so no Episode change can stale it.
  hygiene: []
}

/** One artifact a Stage Run produced: a reference, never the bytes (Spec §4.1.1). */
export type OutputRef = { path: string; bytes: number; sha256: string }

/** Why a Stage waits for a person rather than for a fix (Spec §4.2.1). A closed set on purpose. */
export type BlockReason = 'human-review' | 'owner-credential' | 'quota' | 'external-approval'

const BLOCK_REASONS: readonly BlockReason[] = ['human-review', 'owner-credential', 'quota', 'external-approval']

function isBlockReason(value: JsonValue | undefined): value is BlockReason {
  return typeof value === 'string' && (BLOCK_REASONS as readonly string[]).includes(value)
}

/**
 * Spec §4.2.1's `unblockedBy`: a machine-readable predicate, never prose. An identifier may stand
 * alone (`acceptance.approved`, `gate:lufs`, `quota.resets_at`) or be compared to a bare token
 * (`gate:lufs>=-14.5`, `quota.resets_at<now`). Anything carrying a space cannot be acted on by the
 * Pipeline Tab or an agent, so it is refused rather than stored.
 */
const UNBLOCK_IDENTIFIER = /^[a-z][a-z0-9_.:-]*$/i
const UNBLOCK_COMPARISON = /^[a-z][a-z0-9_.:-]*(?:>=|<=|==|>|<|=)[A-Za-z0-9_.:+-]+$/i

function isUnblockPredicate(value: string): boolean {
  return UNBLOCK_IDENTIFIER.test(value) || UNBLOCK_COMPARISON.test(value)
}

/**
 * Spec §4.2.1's 允许的下一状态 column, read as a table: the machine refuses anything the table does
 * not allow, which is what keeps `blocked` (waiting on a person) from being rewritten as `failed`
 * (something to fix) and `stale` from quietly losing the run it demoted.
 */
const NEXT_STATES: Record<StageState['state'], readonly StageState['state'][]> = {
  pending: ['running', 'skipped', 'blocked'],
  running: ['succeeded', 'failed', 'blocked'],
  succeeded: ['stale', 'running'],
  failed: ['running', 'pending'],
  blocked: ['pending', 'running'],
  stale: ['running', 'pending'],
  skipped: ['pending']
}

/**
 * Whether a Stage in this state may start. `running` is the one state that cannot: a second Job
 * for the same Stage would pay for the same work twice. `skipped` starts through `pending`, both
 * of which the table above allows, so a person who changes their mind is not locked out.
 *
 * A `blocked` Stage is startable because the table allows it, and whether its `unblockedBy`
 * actually holds is the caller's to judge: the Gate engine that could evaluate one lands with
 * M1-6, and this module will not pretend to judge a predicate it cannot read.
 */
function canStart(state: StageState['state']): boolean {
  if (NEXT_STATES[state].includes('running')) return true
  return NEXT_STATES[state].includes('pending') && NEXT_STATES.pending.includes('running')
}

/**
 * The seven Stage States in the shape Spec §4.2.1 fixes. Only `running` is not terminal; `stale`
 * keeps `lastGoodRunId` so "there was a usable result" and "it no longer counts" can both be true.
 */
export type StageState =
  | { state: 'pending' }
  | { state: 'running'; startedAt: string; runnerId?: string }
  | { state: 'succeeded'; runId: string; fingerprint: string; outputs: OutputRef[] }
  | { state: 'failed'; error: { kind: string; message: string; at: string }; interrupted?: boolean }
  | { state: 'blocked'; reason: BlockReason; unblockedBy: string; since: string }
  | { state: 'stale'; lastGoodRunId: string; staleSince: string; upstreamChanged: string[] }
  | { state: 'skipped'; skipReason: string }

/** One row of the table the Pipeline Tab draws, in flow order. */
export type StageRow = { name: StageName; state: StageState }

/** Everything a Stage request may refuse with; the names follow Spec §4.10's `unrecovered-run`. */
export type StageRefusalCode =
  | 'stage-unknown'
  | 'stage-unreadable'
  | 'stage-unwritable'
  | 'missing-input'
  | 'unrecovered-run'
  | 'outcome-invalid'
  | 'request-invalid'

export type StageRefusal = { code: StageRefusalCode; message: string }

export type StageStatusAnswer =
  | { ok: true; slug: string; preset: { id: string; version: string }; stages: StageRow[] }
  | { ok: false; error: StageRefusal }

/** The Job a Stage still needs. How many Provider Jobs it splits into is the Port's `plan()`
 *  (Spec §4.3.2), which lands with the nine Ports (M1-5); the machine plans one Stage run. */
export type StageJob = { stage: StageName; fingerprint: string }

export type StagePlanAnswer =
  | { ok: true; state: 'noop'; fingerprint: string; runId: string; jobs: [] }
  | { ok: true; state: 'runnable'; fingerprint: string; jobs: StageJob[] }
  | { ok: false; error: StageRefusal }

/** A downstream Stage that was demoted by this run, so the answer says what it cost. */
export type StageStaledRow = { stage: StageName; lastGoodRunId: string }

export type StageRunAnswer =
  | {
      ok: true
      state: 'running'
      stageRunId: string
      fingerprint: string
      startedAt: string
      staled: StageStaledRow[]
    }
  | { ok: true; state: 'noop'; fingerprint: string; runId: string }
  | { ok: false; error: StageRefusal }

/**
 * What a Stage Run came to, shaped by Spec §4.3.1's `StageRunResult` plus the person's `skipped`.
 * The Runner answers with the fingerprint its run was planned under; the machine stamps `at` on a
 * failure and `since` on a block, so a caller cannot backdate either.
 */
export type StageOutcome =
  | { state: 'succeeded'; fingerprint: string; outputs: OutputRef[] }
  | { state: 'failed'; error: { kind: string; message: string } }
  | { state: 'blocked'; reason: BlockReason; unblockedBy: string }
  | { state: 'skipped'; skipReason: string }

export type StageFinishAnswer = { ok: true; state: StageState } | { ok: false; error: StageRefusal }

/**
 * What asking a Runner to claim a Stage Run again came to (Spec §4.2.3 rule 3). `observing` keeps
 * the row `running`; `interrupted` marks it `failed{interrupted:true}`; a Stage that is not
 * `running` has nothing to recover, which makes the call safe to make on every startup.
 */
export type StageRecoverAnswer =
  | { ok: true; state: 'observing' | 'interrupted' | 'nothing-to-recover' }
  | { ok: false; error: StageRefusal }

type RowTable = Record<StageName, StageState>

/** A name outside the nine is refused rather than defaulted: a typo must not invent a Stage. */
function knownStage(stage: StageName): { ok: true } | { ok: false; error: StageRefusal } {
  if ((STAGE_ORDER as readonly string[]).includes(stage)) return { ok: true }
  return refusal('stage-unknown', `${String(stage)} is not one of the nine Stages (Spec §4.3.2).`)
}

type Opened =
  | {
      ok: true
      directory: string
      file: string
      /** True when the descriptor answered from a `.chaoai.json` alias: readable, never writable. */
      deprecated: boolean
      slug: string
      preset: { id: string; version: string }
      descriptor: JsonObject
      rows: RowTable
    }
  | { ok: false; error: StageRefusal }

function refusal(code: StageRefusalCode, message: string): { ok: false; error: StageRefusal } {
  return { ok: false, error: { code, message } }
}

function isObject(value: JsonValue | undefined): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * A worker request arrives as JSON, so a field typed as an object may be anything at runtime. This
 * reads it as one object or an empty one, and keeps the cast here instead of at every read.
 */
function asObject(value: unknown): JsonObject {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {}
  // Checked above: the value is a plain object, so its members are the JSON it was decoded from.
  return value as JsonObject
}

function isFilledString(value: JsonValue | undefined): value is string {
  return typeof value === 'string' && value.trim() !== ''
}

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

/**
 * The one canonical form a fingerprint is taken of: object keys sorted, no whitespace. The
 * descriptor's own writer keeps a readable form for bytes on disk; this one exists so two equal
 * snapshots always hash equally, whatever order their keys arrived in.
 */
function canonicalJson(value: JsonValue): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  const keys = Object.keys(value).sort(compareStrings)
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`
}

/**
 * Spec §4.2.2's whitelist in the only form this build can honour: a setting belongs to a Stage
 * when its key names that Stage's Port (`render.fps`, `qa.gateScale`). The keys §4.3.5 fixes —
 * `h3_idle_timeout`, `h3_max_timeout`, `proxy_fallback` — bound time and transport rather than
 * changing what a Stage produces, so no Stage claims them and they stay out of every fingerprint.
 * A timestamp-ish key never enters even when it is whitelisted: a fingerprint that moves with the
 * clock would make every run stale (Spec §4.2.2's 禁止写入时间戳类字段).
 */
const TIMESTAMP_KEY = /(?:^|[._-])(at|since|time|timestamp)$/i

function settingsSnapshot(descriptor: JsonObject, stage: StageName): JsonObject {
  const declared = isObject(descriptor.settings) ? descriptor.settings : {}
  const prefix = `${STAGE_PORT[stage]}.`
  const snapshot: JsonObject = {}
  for (const key of Object.keys(declared).sort(compareStrings)) {
    if (!key.startsWith(prefix) || TIMESTAMP_KEY.test(key)) continue
    const value = declared[key]
    // Numbers as decimal strings and booleans as `true`/`false`, so 1, 1.0 and true/false cannot
    // hash two ways for one meaning. Null stays null: "unset" is a value a Stage can depend on.
    if (value === null || typeof value === 'string') snapshot[key] = value
    else if (typeof value === 'number') snapshot[key] = String(value)
    else if (typeof value === 'boolean') snapshot[key] = value ? 'true' : 'false'
  }
  return snapshot
}

/** One input file's identity: the `paths.*` value as declared, never an absolute path. */
type InputHash = { path: string; sha256: string }

type Fingerprinted = { ok: true; fingerprint: string } | { ok: false; missing: string[] }

/**
 * Spec §4.2.2: `sha256(canonical({ inputs, provider, preset, settings }))`. Inputs are content
 * hashes read from disk, sorted by path; a Provider is not bound yet (M1-5 binds them per Port),
 * so its identity is present but null — binding one later changes every fingerprint, which is the
 * right answer for "the same inputs now go through a different tool".
 */
function fingerprintOf(directory: string, descriptor: JsonObject, stage: StageName): Fingerprinted {
  const paths = isObject(descriptor.paths) ? descriptor.paths : {}
  const preset = isObject(descriptor.preset) ? descriptor.preset : {}
  const inputs: InputHash[] = []
  const missing: string[] = []
  for (const key of STAGE_INPUTS[stage]) {
    const declared = paths[key]
    // An optional path the descriptor omits is not part of this Stage's input set at all.
    if (typeof declared !== 'string') continue
    const file = join(directory, declared)
    if (!existsSync(file)) {
      missing.push(declared)
      continue
    }
    inputs.push({ path: declared, sha256: sha256(readFileSync(file, 'utf8')) })
  }
  if (missing.length > 0) return { ok: false, missing }

  const payload: JsonObject = {
    inputs: inputs.sort((left, right) => compareStrings(left.path, right.path)),
    provider: { port: STAGE_PORT[stage], id: null, version: null },
    preset: { id: String(preset.id), version: String(preset.version) },
    settings: settingsSnapshot(descriptor, stage)
  }
  return { ok: true, fingerprint: `sha256:${sha256(canonicalJson(payload))}` }
}

function decodeOutputs(value: JsonValue | undefined): OutputRef[] | string {
  if (!Array.isArray(value)) return 'must be a list of OutputRef records.'
  const outputs: OutputRef[] = []
  for (const entry of value) {
    if (!isObject(entry)) return 'must hold OutputRef records.'
    if (!isFilledString(entry.path)) return 'holds an OutputRef without a path.'
    if (typeof entry.bytes !== 'number') return 'holds an OutputRef without a byte count.'
    if (!isFilledString(entry.sha256)) return 'holds an OutputRef without a sha256.'
    outputs.push({ path: entry.path, bytes: entry.bytes, sha256: entry.sha256 })
  }
  return outputs
}

type DecodedRow = { ok: true; state: StageState } | { ok: false; message: string }

function broken(name: StageName, what: string): DecodedRow {
  return { ok: false, message: `stages.${name}.${what}` }
}

/**
 * Reads one stored row into a Stage State, refusing a row that does not fit its shape. Spec §4.1.1
 * leaves the seven states to this milestone, so this is where a hand-edited `blocked` without
 * `unblockedBy` stops being accepted. A missing row is `pending`: nine Stages exist whether or not
 * anyone has run one, and every state's required fields are checked by its own small reader.
 */
function decodeRow(name: StageName, stored: JsonValue | undefined): DecodedRow {
  if (stored === undefined) return { ok: true, state: { state: 'pending' } }
  if (!isObject(stored)) return broken(name, 'must be a Stage record object.')
  switch (stored.state) {
    case 'pending':
      return { ok: true, state: { state: 'pending' } }
    case 'running':
      return decodeRunning(name, stored)
    case 'succeeded':
      return decodeSucceeded(name, stored)
    case 'stale':
      return decodeStale(name, stored)
    case 'failed':
      return decodeFailed(name, stored)
    case 'blocked':
      return decodeBlocked(name, stored)
    case 'skipped':
      return isFilledString(stored.skipReason)
        ? { ok: true, state: { state: 'skipped', skipReason: stored.skipReason } }
        : broken(name, 'skipReason is required: a skip must say why.')
    default:
      return broken(name, 'state is not one of the seven Stage States.')
  }
}

function decodeRunning(name: StageName, stored: JsonObject): DecodedRow {
  if (!isFilledString(stored.startedAt)) return broken(name, 'startedAt is required.')
  const runnerId = stored.runnerId
  if (runnerId !== undefined && !isFilledString(runnerId)) {
    return broken(name, 'runnerId must be a non-empty string.')
  }
  return {
    ok: true,
    state: runnerId === undefined
      ? { state: 'running', startedAt: stored.startedAt }
      : { state: 'running', startedAt: stored.startedAt, runnerId }
  }
}

function decodeSucceeded(name: StageName, stored: JsonObject): DecodedRow {
  if (!isFilledString(stored.runId)) return broken(name, 'runId is required.')
  if (!isFilledString(stored.fingerprint)) return broken(name, 'fingerprint is required.')
  const outputs = decodeOutputs(stored.outputs)
  if (typeof outputs === 'string') return broken(name, `outputs ${outputs}`)
  return {
    ok: true,
    state: { state: 'succeeded', runId: stored.runId, fingerprint: stored.fingerprint, outputs }
  }
}

/** A demoted row keeps the run it used to trust, so losing either half is not a small loss. */
function decodeStale(name: StageName, stored: JsonObject): DecodedRow {
  if (!isFilledString(stored.lastGoodRunId)) {
    return broken(name, 'lastGoodRunId is required: stale keeps the run it demoted.')
  }
  if (!isFilledString(stored.staleSince)) return broken(name, 'staleSince is required.')

  const storedUpstream = stored.upstreamChanged
  const upstreamChanged: string[] = []
  if (Array.isArray(storedUpstream)) {
    for (const entry of storedUpstream) {
      if (!isFilledString(entry)) return broken(name, 'upstreamChanged must hold names.')
      upstreamChanged.push(entry)
    }
  }
  if (upstreamChanged.length === 0) {
    return broken(name, 'upstreamChanged must name what moved upstream.')
  }
  return {
    ok: true,
    state: { state: 'stale', lastGoodRunId: stored.lastGoodRunId, staleSince: stored.staleSince, upstreamChanged }
  }
}

/** 有错要修: the error must say what kind of thing broke and what to read about it. */
function decodeFailed(name: StageName, stored: JsonObject): DecodedRow {
  const error = stored.error
  if (!isObject(error)) return broken(name, 'error is required: a failed Stage must name what broke.')
  for (const key of ['kind', 'message', 'at'] as const) {
    if (!isFilledString(error[key])) return broken(name, `error.${key} is required.`)
  }
  const interrupted = stored.interrupted
  if (interrupted !== undefined && typeof interrupted !== 'boolean') {
    return broken(name, 'interrupted is true or absent, nothing else.')
  }
  const failed: Extract<StageState, { state: 'failed' }> = {
    state: 'failed',
    error: { kind: error.kind as string, message: error.message as string, at: error.at as string }
  }
  if (interrupted !== undefined) failed.interrupted = interrupted
  return { ok: true, state: failed }
}

/** 等人: it must say which kind of wait, and exactly what ends it (Spec §4.2.1). */
function decodeBlocked(name: StageName, stored: JsonObject): DecodedRow {
  if (!isBlockReason(stored.reason)) {
    return broken(name, `reason must be one of ${BLOCK_REASONS.join(', ')}.`)
  }
  if (!isFilledString(stored.unblockedBy) || !isUnblockPredicate(stored.unblockedBy)) {
    return broken(
      name,
      'unblockedBy must be a machine-readable predicate such as acceptance.approved or gate:lufs>=-14.5, not prose.'
    )
  }
  if (!isFilledString(stored.since)) return broken(name, 'since is required.')
  return {
    ok: true,
    state: { state: 'blocked', reason: stored.reason, unblockedBy: stored.unblockedBy, since: stored.since }
  }
}

function encodeRow(state: StageState): JsonObject {
  switch (state.state) {
    case 'pending':
      return { state: 'pending' }
    case 'running':
      return state.runnerId === undefined
        ? { state: 'running', startedAt: state.startedAt }
        : { state: 'running', startedAt: state.startedAt, runnerId: state.runnerId }
    case 'succeeded':
      return {
        state: 'succeeded',
        runId: state.runId,
        fingerprint: state.fingerprint,
        outputs: state.outputs
      }
    case 'failed': {
      const stored: JsonObject = { state: 'failed', error: { ...state.error } }
      if (state.interrupted !== undefined) stored.interrupted = state.interrupted
      return stored
    }
    case 'blocked':
      return { state: 'blocked', reason: state.reason, unblockedBy: state.unblockedBy, since: state.since }
    case 'stale':
      return {
        state: 'stale',
        lastGoodRunId: state.lastGoodRunId,
        staleSince: state.staleSince,
        upstreamChanged: state.upstreamChanged
      }
    case 'skipped':
      return { state: 'skipped', skipReason: state.skipReason }
  }
}

function encodeRows(rows: RowTable): JsonObject {
  const stages: JsonObject = {}
  for (const name of STAGE_ORDER) stages[name] = encodeRow(rows[name])
  return stages
}

/** Reads the Episode and the nine rows it carries, or says why it could not. */
function open(dir: string): Opened {
  const read = readEpisode(dir)
  if (!read.ok) return refusal('stage-unreadable', read.error.message)

  const descriptor = read.descriptor
  const stages = isObject(descriptor.stages) ? descriptor.stages : {}
  const rows = {} as RowTable
  for (const name of STAGE_ORDER) {
    const decoded = decodeRow(name, stages[name])
    if (!decoded.ok) return refusal('stage-unreadable', decoded.message)
    rows[name] = decoded.state
  }
  // Stage names are contract and only ever added (Spec §4.3.2). A tenth name this build does not
  // know is refused rather than dropped by the next write, because a write rewrites the whole map.
  for (const stored of Object.keys(stages)) {
    if ((STAGE_ORDER as readonly string[]).includes(stored)) continue
    return refusal('stage-unreadable', `stages.${stored} is not one of the nine Stages this build knows.`)
  }

  const preset = isObject(descriptor.preset) ? descriptor.preset : {}
  const opened = {
    ok: true as const,
    directory: resolve(dir),
    file: read.file,
    deprecated: read.deprecated,
    slug: String(descriptor.slug),
    preset: { id: String(preset.id), version: String(preset.version) },
    descriptor,
    rows
  }
  return { ...opened, rows: deriveRows(opened) }
}

/** A file's last write, or 0 when it is not there: a missing input is already reported as one. */
function mtimeOf(file: string): number {
  try {
    return statSync(file).mtimeMs
  } catch {
    return 0
  }
}

/**
 * When the files a Stage reads last moved: its own input files, plus the descriptor, which carries
 * the Preset binding. A `stale` derived from drift is dated by those files rather than by the read,
 * so two reads of one drift agree on when it began — and a read stays free of side effects.
 */
function driftSince(
  directory: string,
  descriptorFile: string,
  descriptor: JsonObject,
  stage: StageName
): string {
  const paths = isObject(descriptor.paths) ? descriptor.paths : {}
  const files = [descriptorFile]
  for (const key of STAGE_INPUTS[stage]) {
    const declared = paths[key]
    if (typeof declared === 'string') files.push(join(directory, declared))
  }
  const newest = files.reduce((latest, file) => Math.max(latest, mtimeOf(file)), 0)
  return new Date(newest === 0 ? Date.now() : newest).toISOString()
}

/**
 * GLOSSARY, Stale: a Stage that was `succeeded` and whose input fingerprint has since changed is
 * no longer trustworthy, so it reads as `stale` and keeps the run it used to trust. That covers
 * both ways a fingerprint moves by itself — an input file's content, and the Preset's version,
 * which is one of its four parts (Spec §4.2.2). An input that is no longer on disk is *not* such a
 * change: that one is reported when someone tries to run the Stage, as `failed{missing-input}`.
 *
 * `upstreamChanged` holds the one name this module has for "the fingerprint's own inputs moved":
 * the literal `inputs`, which is never one of the nine Stage names, so a reader can tell a drift
 * from a rerun without a second field.
 */
function deriveRows(opened: Extract<Opened, { ok: true }>): RowTable {
  const rows = { ...opened.rows }
  for (const name of STAGE_ORDER) {
    const row = rows[name]
    if (row.state !== 'succeeded') continue
    const fingerprinted = fingerprintOf(opened.directory, opened.descriptor, name)
    if (!fingerprinted.ok) continue
    if (fingerprinted.fingerprint === row.fingerprint) continue
    rows[name] = {
      state: 'stale',
      lastGoodRunId: row.runId,
      staleSince: driftSince(opened.directory, opened.file, opened.descriptor, name),
      upstreamChanged: ['inputs']
    }
  }
  return rows
}

/**
 * Writes the nine rows back through the descriptor, which is the only seam out (ADR-0003). An
 * Episode whose descriptor answered from a `.chaoai.json` alias is refused instead: Spec §4.1.2
 * keeps an alias read-only and makes its migration an explicit, backed-up act, so a Stage request
 * must not quietly leave a canonical descriptor behind on its way out.
 */
function commit(opened: Extract<Opened, { ok: true }>): { ok: true } | { ok: false; error: StageRefusal } {
  if (opened.deprecated) {
    return refusal(
      'stage-unwritable',
      `${opened.file} is a deprecated alias, so this Episode cannot record Stage Runs yet: migrate it first (descriptor.migrate).`
    )
  }
  const written = writeEpisode(opened.directory, { ...opened.descriptor, stages: encodeRows(opened.rows) })
  if (!written.ok) return refusal('stage-unwritable', written.error.message)
  return { ok: true }
}

type Decision =
  | { ok: true; kind: 'noop'; fingerprint: string; runId: string }
  | { ok: true; kind: 'run'; fingerprint: string }
  | { ok: false; error: StageRefusal; missing?: readonly string[] }

/**
 * What starting this Stage would mean, without doing it: a Stage that already holds the run its
 * current fingerprint would produce needs no Job (Spec §4.2.3 rule 4), unless the caller forces it.
 */
function decide(opened: Extract<Opened, { ok: true }>, stage: StageName, force: boolean): Decision {
  const row = opened.rows[stage]
  if (!canStart(row.state)) {
    return refusal(
      'unrecovered-run',
      `${stage} is already running: recover it, or cancel it, before running it a second time.`
    )
  }
  if (row.state === 'failed' && row.interrupted === true) {
    // Spec §4.10 guard 2: a run nobody can account for is not re-queued, because the first one
    // may still be paying for a GPU outside this plugin. A person clears this, not a retry.
    return refusal(
      'unrecovered-run',
      `${stage} was interrupted: confirm it by hand with the manual tier before running it again.`
    )
  }

  const fingerprinted = fingerprintOf(opened.directory, opened.descriptor, stage)
  if (!fingerprinted.ok) {
    return {
      ...refusal('missing-input', `${stage} cannot run: ${fingerprinted.missing.join(', ')} is not on disk.`),
      missing: fingerprinted.missing
    }
  }

  const { fingerprint } = fingerprinted
  if (!force && row.state === 'succeeded' && row.fingerprint === fingerprint) {
    return { ok: true, kind: 'noop', fingerprint, runId: row.runId }
  }
  return { ok: true, kind: 'run', fingerprint }
}

/** The nine rows the Pipeline Tab draws, with what is true now (Spec §4.6.1: no side effect). */
export function stageStatus(dir: string): StageStatusAnswer {
  const opened = open(dir)
  if (!opened.ok) return opened
  return {
    ok: true,
    slug: opened.slug,
    preset: opened.preset,
    stages: STAGE_ORDER.map((name) => ({ name, state: opened.rows[name] }))
  }
}

/** What running this Stage would need, as a pure calculation (Spec §4.6.1). */
export function stagePlan(dir: string, input: { stage: StageName; force?: boolean }): StagePlanAnswer {
  const known = knownStage(input.stage)
  if (!known.ok) return known
  if (input.force !== undefined && typeof input.force !== 'boolean') {
    return refusal('request-invalid', 'force is true or absent, nothing else.')
  }
  const opened = open(dir)
  if (!opened.ok) return opened

  // A plan reports what a run would need and writes nothing, so a missing input is a refusal here
  // and a recorded `failed{missing-input}` only when someone actually runs the Stage.
  const decision = decide(opened, input.stage, input.force === true)
  if (!decision.ok) return { ok: false, error: decision.error }
  if (decision.kind === 'noop') {
    return { ok: true, state: 'noop', fingerprint: decision.fingerprint, runId: decision.runId, jobs: [] }
  }
  return {
    ok: true,
    state: 'runnable',
    fingerprint: decision.fingerprint,
    jobs: [{ stage: input.stage, fingerprint: decision.fingerprint }]
  }
}

/** A Stage Run's id: the Episode, Stage, fingerprint and start instant it belongs to, truncated. */
function runIdOf(slug: string, stage: StageName, fingerprint: string, startedAt: string): string {
  return `run-${sha256([slug, stage, fingerprint, startedAt].join('\u0000')).slice(0, 12)}`
}

/** Starts a Stage: one write that records the run and whatever the run cost downstream. */
export function stageRun(
  dir: string,
  input: { stage: StageName; force?: boolean; runnerId?: string }
): StageRunAnswer {
  const known = knownStage(input.stage)
  if (!known.ok) return known
  if (input.force !== undefined && typeof input.force !== 'boolean') {
    return refusal('request-invalid', 'force is true or absent, nothing else.')
  }
  if (input.runnerId !== undefined && !isFilledString(input.runnerId)) {
    // Written, an unusable runnerId would make the whole table unreadable on the next request.
    return refusal('request-invalid', 'runnerId must be the non-empty handle its Runner uses.')
  }
  const opened = open(dir)
  if (!opened.ok) return opened
  const decision = decide(opened, input.stage, input.force === true)
  if (!decision.ok) {
    // Spec §4.2.2: a declared input that is not on disk fails the run as `missing-input`. It is
    // explicitly not a fingerprint change, so no recorded result is demoted to stale on the way —
    // the failure is recorded against the Stage that cannot run, and nobody else.
    if (decision.missing !== undefined) {
      opened.rows[input.stage] = {
        state: 'failed',
        error: { kind: 'missing-input', message: decision.error.message, at: new Date().toISOString() }
      }
      const written = commit(opened)
      if (!written.ok) return written
    }
    return { ok: false, error: decision.error }
  }
  if (decision.kind === 'noop') {
    return { ok: true, state: 'noop', fingerprint: decision.fingerprint, runId: decision.runId }
  }

  const startedAt = new Date().toISOString()
  const stageRunId = runIdOf(opened.slug, input.stage, decision.fingerprint, startedAt)
  opened.rows[input.stage] =
    input.runnerId === undefined
      ? { state: 'running', startedAt }
      : { state: 'running', startedAt, runnerId: input.runnerId }

  // Spec §4.2.3 rule 1: a Stage that starts over may produce different artifacts, so every
  // downstream row that still trusted its result stops trusting it — demoted, never cleared, so
  // "there was a usable result" and "it no longer counts" stay true at once (ADR-0004).
  const staled: StageStaledRow[] = []
  for (const name of STAGE_ORDER.slice(STAGE_ORDER.indexOf(input.stage) + 1)) {
    const row = opened.rows[name]
    if (row.state !== 'succeeded') continue
    opened.rows[name] = {
      state: 'stale',
      lastGoodRunId: row.runId,
      staleSince: startedAt,
      upstreamChanged: [input.stage]
    }
    staled.push({ stage: name, lastGoodRunId: row.runId })
  }

  const written = commit(opened)
  if (!written.ok) return written
  return { ok: true, state: 'running', stageRunId, fingerprint: decision.fingerprint, startedAt, staled }
}

/**
 * Maps an answer onto the row it would store, copying fields without judging them; whether a
 * state's required fields are there is `decodeRow`'s business, so the two agree by construction.
 * A caller cannot set `interrupted`: only `stage.recover` learns that a launched run is gone.
 */
function outcomeToRow(stageRunId: string | undefined, result: JsonObject, now: string): JsonObject {
  switch (result.state) {
    case 'succeeded':
      return {
        state: 'succeeded',
        runId: stageRunId ?? null,
        fingerprint: result.fingerprint ?? null,
        outputs: result.outputs ?? null
      }
    case 'failed': {
      const error = isObject(result.error) ? result.error : {}
      return { state: 'failed', error: { kind: error.kind ?? null, message: error.message ?? null, at: now } }
    }
    case 'blocked':
      return {
        state: 'blocked',
        reason: result.reason ?? null,
        unblockedBy: result.unblockedBy ?? null,
        since: now
      }
    case 'skipped':
      return { state: 'skipped', skipReason: result.skipReason ?? null }
    default:
      return { state: result.state ?? null }
  }
}

/**
 * Records what a Stage Run came to: the Runner's callback (Spec §4.2.1: 谁写) and the one door out
 * of `running`. Three things decide an answer — the row it proposes must be one of the seven in
 * the shape that state requires, Spec §4.2.1's table must allow the move, and only then is it
 * written. A refused answer changes nothing, so a Stage stays exactly where a person left it.
 */
export function stageFinish(
  dir: string,
  input: { stage: StageName; stageRunId?: string; result: StageOutcome }
): StageFinishAnswer {
  const known = knownStage(input.stage)
  if (!known.ok) return known
  const opened = open(dir)
  if (!opened.ok) return opened

  const now = new Date().toISOString()
  const proposed = outcomeToRow(input.stageRunId, asObject(input.result), now)
  const checked = decodeRow(input.stage, proposed)
  if (!checked.ok) return refusal('outcome-invalid', checked.message)

  const from = opened.rows[input.stage].state
  const to = checked.state.state
  if (!NEXT_STATES[from].includes(to)) {
    return refusal('outcome-invalid', `${input.stage} cannot go from ${from} to ${to} (Spec §4.2.1).`)
  }

  opened.rows[input.stage] = checked.state
  const written = commit(opened)
  if (!written.ok) return written
  return { ok: true, state: checked.state }
}

/**
 * Asks a Runner whether it can still claim the Stage Run this Episode says is `running` (Spec
 * §4.2.3 rule 3). Orca drops a worker's memory on every save, so a `running` row outlives the
 * process that started it: either the Runner hands back a handle and the row keeps being observed,
 * or nobody owns the run — and then it becomes `failed{interrupted:true}`, which refuses to start
 * again rather than pay twice for work that may still be going on outside the plugin.
 *
 * The Runner's own answer arrives as `runnerRecovers`; the machine decides what an unclaimable run
 * becomes, so that decision does not move into whichever Runner implementation happens to ask.
 */
export function stageRecover(
  dir: string,
  input: { stage: StageName; runnerRecovers: boolean }
): StageRecoverAnswer {
  const known = knownStage(input.stage)
  if (!known.ok) return known
  if (typeof input.runnerRecovers !== 'boolean') {
    return refusal('request-invalid', 'runnerRecovers is what the Runner answered: true or false.')
  }
  const opened = open(dir)
  if (!opened.ok) return opened

  const row = opened.rows[input.stage]
  if (row.state !== 'running') return { ok: true, state: 'nothing-to-recover' }
  // A row that never named its Runner has no handle to hand back, whatever the Runner claims.
  if (input.runnerRecovers && row.runnerId !== undefined) return { ok: true, state: 'observing' }

  opened.rows[input.stage] = {
    state: 'failed',
    error: {
      kind: 'interrupted',
      message: `${input.stage} was still running when the worker restarted, and its Runner could not claim it again. It may still be running outside: confirm it by hand with the manual tier before running it again.`,
      at: new Date().toISOString()
    },
    interrupted: true
  }
  const written = commit(opened)
  if (!written.ok) return written
  return { ok: true, state: 'interrupted' }
}
