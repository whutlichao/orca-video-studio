// 「采纳」(adopt) is the one write path that predates this plugin (ADR-0011, Spec §4.8.2): a person
// names one Episode folder that has been in production for a while, and this module writes the file
// the plugin needs — a canonical `episode.video.json` with all nine Stages `pending` — plus one empty
// Stage Run folder per Stage. Nothing is moved and no layout is rewritten, because the folder may be
// mid-production and its owner never agreed to a migration.
//
// Three rules this module keeps so nothing else has to:
//   * One Episode per call, explicitly asked for. There is no batch import and no first-run
//     migration: an index scan is a read (ADR-0011), and this is the only door that writes one.
//   * A file already on disk is copied to `<name>.bak-<ISO8601>` before it is touched, never
//     deleted. A second adoption of the same Episode writes nothing at all (`already-adopted`).
//   * `deliveries/vN/` is read and never written — not by adoption, not by 认账 — so a Delivery
//     stays the immutable snapshot Spec §4.8.1 promises.
//
// Behind these requests: how a folder that predates the plugin is told from a template or a shared
// entry, which existing file is the newest script, when an alias has to be migrated first and which
// backup that leaves, where a Stage Run folder lives, and which existing artifacts a Gate can judge
// today. A caller gets an answer about one Episode and never learns a rule.
//
// One name to keep straight: `claimArtifacts` is 认账 — taking existing artifacts as a Stage's
// result. It is not GLOSSARY's **Claim**, which is an executor taking a Note on the Review Desk
// (ADR-0008), and the request name is the one this milestone's ticket fixed.
import type { JsonValue } from 'orca'
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { migrateEpisode, readEpisode, writeEpisode, type JsonObject } from './descriptor.ts'
import type { IndexKind } from './index.ts'
import {
  STAGE_ORDER,
  stagePlan,
  stageStatus,
  type OutputRef,
  type StageName,
  type StageRow,
  type StageState
} from './stages.ts'

/**
 * The retired extension ADR-0003 keeps readable: an Episode that still carries one has to be
 * migrated before it can be adopted, and the migration is the migration module's, not a copy of it.
 */
const ALIAS_SUFFIX = '.chaoai.json'
/** Where a Stage Run's record and artifacts go. Nine folders, one per Stage (Spec §4.8.2). */
const STAGE_RUNS_DIR = 'stage-runs'
/** Where Deliveries live, one immutable folder per version (Spec §4.8.1). Never written here. */
const DELIVERIES_DIR = 'deliveries'
/** A version folder: `v1`, `v12`. `tmp` and `v2_superseded_1219` are not Deliveries. */
const VERSION_DIR = /^v[0-9]+$/
/** A template by name, `douyin-mg-template` and every `*-template` beside it (Spec §4.8.1). */
const TEMPLATE_SUFFIX = /-template$/
/** A template by shape: it carries a `template/` folder of its own and has no Delivery. */
const TEMPLATE_DIR = 'template'
/** Shared by name: these two point at the engine repository rather than at an Episode. */
const SHARED_SLUGS = new Set(['engine', 'brand'])
/** `slug` is kebab-case: the one string in a descriptor other code may treat as an id. */
const KEBAB_CASE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
/**
 * The versioned script ADR-0011's heuristic already looks for. The number after `v` is what ranks
 * two revisions, so `copy_v10` outranks `script_v9` instead of sorting alphabetically.
 */
const SCRIPT_REVISION = /^(?:script|copy)_v(\d+)/
/**
 * Names an Episode folder is expected to carry when the folder does not show a better candidate.
 * Both are required `paths.*` entries (Spec §4.1.1), so adoption has to name something; saying the
 * name is a placeholder is what keeps this from reading as a fact.
 */
const CONVENTIONAL_PATHS = { script: 'script.md', shots: 'shots.json' } as const
/** The render entry page Spec §4.1.1 lists as `paths.timeline`; optional, so never invented. */
const TIMELINE_FILE = 'index.html'

/** The `paths.*` keys an adopting person may correct, all of them file references but `deliveries`. */
export type AdoptPaths = {
  script?: string
  shots?: string
  timeline?: string
  assets?: string
}

/**
 * What one explicit adoption asks for. `preset` is required: Spec §4.4.5 keeps thresholds and
 * defaults in Preset data, so the kernel has no built-in Preset to fall back to and this build
 * ships no `presets/` registry yet — a person (or the console on their behalf) names the binding.
 */
export type AdoptInput = {
  /** The one Episode folder to adopt, absolute or relative to the worker's folder. */
  dir: string
  preset: { id: string; version: string }
  /** The Episode's identity; the folder name when omitted, and never assumed from content. */
  slug?: string
  /** What the console shows as the title; the folder name when omitted. */
  title?: string
  /** Corrections to the paths this module would otherwise take from the folder. */
  paths?: AdoptPaths
}

/** Something a caller should show beside an adoption that did happen. */
export type AdoptNotice = {
  /**
   * `adopted-from-alias`: a retired descriptor was migrated first, and the answer says which copy
   * that left. `descriptor-present`: a descriptor already answered, so nothing was written.
   * `inferred-path`: a `paths.*` value was read from the folder and is a guess. `conventional-path`:
   * a required `paths.*` value is a placeholder because the folder showed no candidate at all.
   */
  code: 'adopted-from-alias' | 'descriptor-present' | 'inferred-path' | 'conventional-path'
  message: string
}

/** `adopt` 的两种结果：这一次写了描述符，或者它本来就在（且什么都没写）。 */
export type AdoptOutcome = 'adopted' | 'already-adopted'

/** What an adoption may refuse with; all kebab-case, none naming an owner (ADR-0002). */
export type AdoptRefusalCode =
  | 'adopt-directory-missing'
  | 'adopt-not-adoptable'
  | 'adopt-request-invalid'
  | 'adopt-descriptor-refused'
  | 'adopt-unwritable'

export type AdoptRefusal = { code: AdoptRefusalCode; message: string }

export type AdoptAnswer =
  | {
      ok: true
      outcome: AdoptOutcome
      /** The Episode folder as the worker resolved it. */
      directory: string
      /** The `slug` the descriptor carries, which a folder name alone does not decide. */
      slug: string
      /** The canonical descriptor on disk. */
      file: string
      /** True only when this call brought `episode.video.json` into being. */
      created: boolean
      /** Every `<name>.bak-<ISO8601>` copy this call made; empty when nothing was touched. */
      backedUp: string[]
      /** Where the nine Stage Run folders live. */
      stageRuns: string
      /** Whether all nine are on disk after this call, which `already-adopted` never changes. */
      stageRunsReady: boolean
      /** The nine Stage names, in flow order: a first adoption leaves every one of them `pending`. */
      stageNames: StageName[]
      /** sha256 of `episode.video.json` as it now reads. */
      sha256: string
      notices: AdoptNotice[]
    }
  | { ok: false; error: AdoptRefusal }

function refusal(code: AdoptRefusalCode, message: string): { ok: false; error: AdoptRefusal } {
  return { ok: false, error: { code, message } }
}

function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isFilledString(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== ''
}

/** Byte order, so two scans of one folder read alike whatever the machine's language. */
function byName(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

/** The version folders under `<dir>/deliveries/`: only a full `v<digits>` is a Delivery. */
function deliveryVersions(dir: string, names: readonly string[]): string[] {
  if (!names.includes(DELIVERIES_DIR)) return []
  const deliveries = join(dir, DELIVERIES_DIR)
  if (!lstatSync(deliveries).isDirectory()) return []
  return readdirSync(deliveries)
    .filter((name) => VERSION_DIR.test(name))
    .sort(byName)
}

/**
 * Which of Spec §4.8.1's three kinds this folder is, read the way an index scan reads it: a link or
 * one of the two shared names points elsewhere; a `*-template` name, or a folder carrying its own
 * `template/` and no Delivery, is a template; everything else may be adopted.
 *
 * The rule set is a second reader of ADR-0011 that the index also implements. It is repeated here
 * rather than imported because an adoption cannot trust a remembered index snapshot — the answer
 * may be days old by the time a person presses adopt — and because the index module owns no
 * exported predicate for it. If a third caller needs the answer, that predicate is what to add.
 */
function kindOf(dir: string): IndexKind {
  const slug = basename(dir)
  const stat = lstatSync(dir)
  if (stat.isSymbolicLink() || SHARED_SLUGS.has(slug)) return 'shared'

  const names = readdirSync(dir).sort(byName)
  const carriesTemplate = names.includes(TEMPLATE_DIR) && lstatSync(join(dir, TEMPLATE_DIR)).isDirectory()
  if (TEMPLATE_SUFFIX.test(slug) || (carriesTemplate && deliveryVersions(dir, names).length === 0)) {
    return 'template'
  }
  return 'episode'
}

/** The files a folder holds, so one read of the listing answers every inference below. */
function filesIn(dir: string): string[] {
  return readdirSync(dir)
    .filter((name) => {
      try {
        return lstatSync(join(dir, name)).isFile()
      } catch {
        return false
      }
    })
    .sort(byName)
}

/** The newest versioned script, ranked by the revision number rather than by the file name. */
function newestScript(files: readonly string[]): string | undefined {
  let best: { name: string; version: number; narration: boolean } | undefined
  for (const name of files) {
    const match = SCRIPT_REVISION.exec(name)
    if (match === null) continue
    const candidate = { name, version: Number(match[1]), narration: name.startsWith('script_') }
    if (
      best === undefined ||
      candidate.version > best.version ||
      (candidate.version === best.version && candidate.narration && !best.narration)
    ) {
      best = candidate
    }
  }
  return best?.name
}

/** The Shot table, preferring the plain name over a `shots_9x16`-style variant of it. */
function shotTable(files: readonly string[]): string | undefined {
  for (const preferred of ['shots.js', 'shots.json']) {
    if (files.includes(preferred)) return preferred
  }
  return files.find((name) => /^shots[_-].*\.(?:js|json)$/.test(name))
}

/** A file by name, when the folder really holds it: how an unversioned name can be evidence. */
function existing(dir: string, name: string): string | undefined {
  return existsSync(join(dir, name)) ? name : undefined
}

/**
 * One `paths.*` value: what the caller corrected, then what the folder proves, then the
 * conventional name — and in the last two cases a notice, so a guess never reads as a fact
 * (ADR-0011's rule for the index applies to a descriptor for the same reason). `candidate` is
 * anything the folder itself showed, the conventional name included when that file is on disk.
 */
function pathValue(
  key: 'script' | 'shots' | 'timeline',
  correction: string | undefined,
  declared: string | undefined,
  candidate: string | undefined,
  notices: AdoptNotice[]
): string | undefined {
  if (isFilledString(correction)) return correction
  if (isFilledString(declared)) return declared
  if (candidate !== undefined) {
    notices.push({
      code: 'inferred-path',
      message: `paths.${key} is ${candidate}, read from this folder (这是猜的). Correct it in the descriptor if that is not the ${key} of this Episode.`
    })
    return candidate
  }
  // `paths.timeline` is optional (Spec §4.1.1), so a folder with no render entry gets no value at
  // all rather than an invented one; the two required paths have to name something.
  const conventional = key === 'timeline' ? undefined : CONVENTIONAL_PATHS[key]
  if (conventional === undefined) return undefined
  notices.push({
    code: 'conventional-path',
    message: `paths.${key} is ${conventional}, the name an Episode is expected to use, because this folder shows no ${key}. That file is not on disk yet.`
  })
  return conventional
}

/** The `paths` an adopted descriptor carries, in Spec §4.1.1's required-then-optional order. */
function inferPaths(dir: string, corrected: AdoptPaths, declared: JsonObject, notices: AdoptNotice[]): JsonObject {
  const files = filesIn(dir)
  const declaredString = (key: string): string | undefined => {
    const value = declared[key]
    return typeof value === 'string' && value.trim() !== '' ? value : undefined
  }

  const script = pathValue(
    'script',
    corrected.script,
    declaredString('script'),
    newestScript(files) ?? existing(dir, CONVENTIONAL_PATHS.script),
    notices
  )
  const shots = pathValue('shots', corrected.shots, declaredString('shots'), shotTable(files), notices)
  const timeline = pathValue(
    'timeline',
    corrected.timeline,
    declaredString('timeline'),
    files.includes(TIMELINE_FILE) ? TIMELINE_FILE : undefined,
    notices
  )
  // `paths.assets` names an Asset Manifest, which a folder shows by a file this build cannot
  // recognize; adoption takes the caller's word for it and never invents one.
  const assets = isFilledString(corrected.assets) ? corrected.assets : declaredString('assets')

  const paths: JsonObject = {}
  if (script !== undefined) paths.script = script
  if (shots !== undefined) paths.shots = shots
  if (timeline !== undefined) paths.timeline = timeline
  if (assets !== undefined) paths.assets = assets
  paths.deliveries = `${DELIVERIES_DIR}/`
  return paths
}

/** The nine rows a first adoption writes: a Stage exists whether or not anyone has run one. */
function pendingStages(): JsonObject {
  const stages: JsonObject = {}
  for (const name of STAGE_ORDER) stages[name] = { state: 'pending' }
  return stages
}

/** Whether an Episode is already in this plugin's layout, so adoption has nothing left to do. */
function alreadyInLayout(descriptor: JsonObject): boolean {
  if (isObject(descriptor.adoptedFrom)) return true
  const stages = isObject(descriptor.stages) ? descriptor.stages : {}
  return Object.values(stages).some((row) => !isObject(row) || row.state !== 'pending')
}

/** The retired descriptor this folder still carries, if any: migration is the descriptor's job. */
function aliasIn(dir: string): string | undefined {
  try {
    return readdirSync(dir)
      .filter((name) => name.endsWith(ALIAS_SUFFIX))
      .sort(byName)[0]
  } catch {
    return undefined
  }
}

/** Whether all nine Stage Run folders are on disk; a read, so `already-adopted` stays a read. */
function stageRunsReady(dir: string): boolean {
  return STAGE_ORDER.every((name) => {
    try {
      return statSync(join(dir, STAGE_RUNS_DIR, name)).isDirectory()
    } catch {
      return false
    }
  })
}

/**
 * One descriptor field, decided in the order the three sources rank: what this adoption was told,
 * then what the descriptor already said (a migrated one keeps its identity, §4.1.1), then the folder.
 */
function chosen(corrected: string | undefined, declared: JsonValue | undefined, fromFolder: string): string {
  if (isFilledString(corrected)) return corrected
  if (isFilledString(declared)) return String(declared)
  return fromFolder
}

/** The Episode folder to adopt, or the refusal that says why not (Spec §4.8.1's three kinds). */
function folderToAdopt(input: AdoptInput): { ok: true; dir: string } | { ok: false; error: AdoptRefusal } {
  const requested = typeof input.dir === 'string' ? input.dir.trim() : ''
  if (requested === '') {
    return refusal('adopt-directory-missing', 'Adoption names one Episode folder, and none was given.')
  }
  const dir = resolve(requested)
  if (!existsSync(dir) || !lstatSync(dir).isDirectory()) {
    return refusal('adopt-directory-missing', `${requested} is not a folder to adopt.`)
  }

  // ADR-0011: a template is visible in the index and never adopted, and a shared entry points at
  // something the Episodes share. Adopting either would be the migration the ADR rules out.
  const kind = kindOf(dir)
  if (kind !== 'episode') {
    return refusal(
      'adopt-not-adoptable',
      `${basename(dir)} is a ${kind}, not an Episode: it cannot be adopted. Only a folder holding one Episode of your own can.`
    )
  }
  return { ok: true, dir }
}

/**
 * The Preset this Episode binds, named by the caller. Spec §4.4.5 keeps thresholds and defaults in
 * Preset data, and this build ships no `presets/` registry, so a kernel default would write a
 * binding to a Preset that may not exist — a lie in the descriptor instead of a convenience.
 */
function presetToBind(
  input: AdoptInput
): { ok: true; preset: { id: string; version: string } } | { ok: false; error: AdoptRefusal } {
  const requested: JsonObject = isObject(input.preset) ? input.preset : {}
  const id = requested.id
  const version = requested.version
  if (!isFilledString(id) || !isFilledString(version)) {
    return refusal(
      'adopt-request-invalid',
      'preset must name the Preset this Episode binds, as { id, version }: this build ships no default to guess one.'
    )
  }
  return { ok: true, preset: { id, version } }
}

/** What a first adoption builds on: the migrated descriptor, if there was one, and its copies. */
type FirstAdoption = { declared: JsonObject; backedUp: string[]; notices: AdoptNotice[] }

type AdoptionState =
  | { ok: true; state: 'already-adopted'; answer: AdoptAnswer }
  | { ok: true; state: 'first-adoption'; first: FirstAdoption }
  | { ok: false; error: AdoptRefusal }

/** The one answer both `already-adopted` paths give: what answered, and what was written for it. */
function alreadyAdopted(found: {
  directory: string
  slug: string
  file: string
  created: boolean
  backedUp: string[]
  sha256: string
  notices: AdoptNotice[]
}): AdoptAnswer {
  return {
    ok: true,
    outcome: 'already-adopted',
    directory: found.directory,
    slug: found.slug,
    file: found.file,
    created: found.created,
    backedUp: found.backedUp,
    stageRuns: join(found.directory, STAGE_RUNS_DIR),
    stageRunsReady: stageRunsReady(found.directory),
    stageNames: [...STAGE_ORDER],
    sha256: found.sha256,
    notices: found.notices
  }
}

/**
 * Whether this Episode is already in the plugin's layout, still has to be adopted, or cannot be
 * reached at all. Read once, before the first write, so a refused request leaves the folder exactly
 * as it was.
 */
function adoptionState(dir: string): AdoptionState {
  const notices: AdoptNotice[] = []
  const read = readEpisode(dir)
  // Only a canonical descriptor means the Episode is already in this plugin's layout: an answer
  // from a retired alias is the one thing adoption still has to change, by migrating it (§4.1.2).
  if (read.ok && !read.deprecated) {
    // Spec §4.8.2's idempotence row: a descriptor that already answers is the whole of adoption.
    notices.push({
      code: 'descriptor-present',
      message: `${basename(read.file)} already answers for this Episode, so adoption wrote nothing. A second adoption never adds a backup or a Stage Run folder.`
    })
    return {
      ok: true,
      state: 'already-adopted',
      answer: alreadyAdopted({
        directory: dir,
        slug: String(read.descriptor.slug),
        file: read.file,
        created: false,
        backedUp: [],
        sha256: read.sha256,
        notices
      })
    }
  }
  if (!read.ok && read.error.code !== 'descriptor-missing') {
    return refusal('adopt-descriptor-refused', read.error.message)
  }

  // A retired `.chaoai.json` is migrated first, by the one module that owns that move, so the copy
  // it leaves behind is the backup this adoption reports (ADR-0003, Spec §4.1.2).
  const alias = aliasIn(dir)
  if (alias === undefined) {
    return { ok: true, state: 'first-adoption', first: { declared: {}, backedUp: [], notices } }
  }

  const migrated = migrateEpisode(dir)
  if (!migrated.ok) return refusal('adopt-descriptor-refused', migrated.error.message)
  const backedUp = migrated.backup === null ? [] : [migrated.backup]
  notices.push({
    code: 'adopted-from-alias',
    message: `${alias} was migrated before this adoption: the original file is kept, and ${migrated.backup ?? 'no copy'} records what it held.`
  })

  const migratedRead = readEpisode(dir)
  if (!migratedRead.ok) return refusal('adopt-descriptor-refused', migratedRead.error.message)
  if (alreadyInLayout(migratedRead.descriptor)) {
    // The migrated descriptor already records Stage Runs or an adoption, so it is not a first one:
    // writing nine `pending` rows over it would demote work nobody asked to demote.
    notices.push({
      code: 'descriptor-present',
      message: `${basename(dir)} already carried Stage Runs or an earlier adoption, so only the migration ran and no Stage row was rewritten.`
    })
    return {
      ok: true,
      state: 'already-adopted',
      answer: alreadyAdopted({
        directory: dir,
        slug: String(migratedRead.descriptor.slug),
        file: migratedRead.file,
        created: migrated.migrated,
        backedUp,
        sha256: migratedRead.sha256,
        notices
      })
    }
  }
  return {
    ok: true,
    state: 'first-adoption',
    first: { declared: migratedRead.descriptor, backedUp, notices }
  }
}

/**
 * Adopts one Episode: writes the descriptor a first adoption produces and the nine empty Stage Run
 * folders, or answers `already-adopted` without touching a byte. Nothing is moved and no layout is
 * rewritten, so a folder that is mid-production is left exactly where its owner put it.
 */
export function adoptEpisode(input: AdoptInput): AdoptAnswer {
  const folder = folderToAdopt(input)
  if (!folder.ok) return folder
  const preset = presetToBind(input)
  if (!preset.ok) return preset
  if (input.title !== undefined && !isFilledString(input.title)) {
    return refusal('adopt-request-invalid', 'title must be a non-empty string when it is given.')
  }
  if (input.paths !== undefined && !isObject(input.paths)) {
    return refusal('adopt-request-invalid', 'paths must be an object of relative paths when it is given.')
  }

  const state = adoptionState(folder.dir)
  if (!state.ok) return state
  if (state.state === 'already-adopted') return state.answer

  const { declared, backedUp, notices } = state.first
  const dir = folder.dir
  const fromFolder = basename(dir)
  const slug = chosen(input.slug, declared.slug, fromFolder)
  if (!KEBAB_CASE.test(slug)) {
    return refusal(
      'adopt-request-invalid',
      `${slug} is not a kebab-case slug (lower-case letters, digits and single hyphens). Pass slug to adopt ${dir} under the name this Episode should have.`
    )
  }
  const title = chosen(input.title, declared.title, fromFolder)

  const declaredPaths = isObject(declared.paths) ? declared.paths : {}
  const paths = inferPaths(dir, input.paths ?? {}, declaredPaths, notices)
  const next: JsonObject = {
    ...declared,
    schemaVersion: 1,
    slug,
    title,
    preset: { id: preset.preset.id, version: preset.preset.version },
    paths,
    stages: pendingStages(),
    adoptedFrom: { path: dir, at: new Date().toISOString() }
  }

  const written = writeEpisode(dir, next)
  if (!written.ok) return refusal('adopt-descriptor-refused', written.error.message)

  // The run folders come after the descriptor: a folder created here holds nothing yet, so a retry
  // after a failure finds them in place and writes only what is missing.
  try {
    for (const name of STAGE_ORDER) mkdirSync(join(dir, STAGE_RUNS_DIR, name), { recursive: true })
  } catch {
    return refusal(
      'adopt-unwritable',
      `${written.file} was written, but the Stage Run folders under ${join(dir, STAGE_RUNS_DIR)} could not be created.`
    )
  }

  return {
    ok: true,
    outcome: 'adopted',
    directory: dir,
    slug,
    file: written.file,
    created: written.created,
    backedUp,
    stageRuns: join(dir, STAGE_RUNS_DIR),
    stageRunsReady: true,
    stageNames: [...STAGE_ORDER],
    sha256: written.sha256,
    notices
  }
}

/** The Gate a claim rests on. A Gate is a machine-decidable condition, never prose (GLOSSARY). */
export type ClaimGateId = 'gate:artifact.present' | 'gate:delivery.versioned'

/** One Stage 认账 pins to existing artifacts, with the Gate that allowed it and the fingerprint. */
export type ClaimedArtifact = {
  stage: StageName
  gate: ClaimGateId
  /** The paths the Gate looked at, relative to the Episode folder. */
  evidence: string[]
  /** The fingerprint the Stage machine computes for this Stage right now (Spec §4.2.2). */
  fingerprint: string
  /** What the Stage is taken to have produced: references, never bytes (Spec §4.1.1). */
  outputs: OutputRef[]
}

/**
 * Why a Stage was left `pending`. `no-gate`: this build has no Gate that could judge it — A1-A6
 * land with the Gate engine (M1-6), and a claim this module cannot check is one it will not make.
 * `no-artifact`: the Gate exists, but nothing it could judge is on disk. `fingerprint-unavailable`:
 * the artifact is there, but the Stage's declared inputs are not all there, so no fingerprint can be
 * written. `not-pending`: the Stage already holds a state, and a claim never demotes one.
 */
export type ClaimSkipReason = 'no-gate' | 'no-artifact' | 'fingerprint-unavailable' | 'not-pending'

export type ClaimPendingRow = { stage: StageName; reason: ClaimSkipReason; detail?: string }

/** What 认账 asks for: one Episode, and whether to write what it found. */
export type ClaimArtifactsInput = { dir: string; dryRun?: boolean }

export type ClaimRefusalCode = 'claim-directory-missing' | 'claim-request-invalid' | 'claim-unreadable' | 'claim-unwritable'

export type ClaimRefusal = { code: ClaimRefusalCode; message: string }

export type ClaimArtifactsAnswer =
  | {
      ok: true
      dryRun: boolean
      directory: string
      claims: ClaimedArtifact[]
      leftPending: ClaimPendingRow[]
      /** The nine rows as they read after this call (before it, on a Dry Run). */
      stages: StageRow[]
      sha256: string
    }
  | { ok: false; error: ClaimRefusal }

function claimRefusal(code: ClaimRefusalCode, message: string): { ok: false; error: ClaimRefusal } {
  return { ok: false, error: { code, message } }
}

/** A file's bytes and the sha256 of exactly those bytes: an OutputRef, not a copy (Spec §4.1.1). */
function outputRef(dir: string, path: string): OutputRef {
  const bytes = readFileSync(join(dir, path))
  return { path, bytes: bytes.byteLength, sha256: createHash('sha256').update(bytes).digest('hex') }
}

/** Where a Stage Run record points when the run happened before this plugin existed. */
function adoptedRunId(slug: string, stage: StageName, fingerprint: string): string {
  return `run-adopted-${createHash('sha256').update(`${slug}\u0000${stage}\u0000${fingerprint}`, 'utf8').digest('hex').slice(0, 12)}`
}

type Candidate =
  | { ok: true; gate: ClaimGateId; evidence: string[]; outputs: string[] }
  | { ok: false; reason: 'no-gate' | 'no-artifact' }

/** The version folders `paths.deliveries` holds, newest last: only a full `v<digits>` counts. */
function deliveryVersionsIn(dir: string, declared: string): { root: string; versions: string[] } {
  const root = declared.replace(/\/+$/, '')
  const absolute = join(dir, root)
  if (!existsSync(absolute) || !lstatSync(absolute).isDirectory()) return { root, versions: [] }
  const versions = readdirSync(absolute)
    .filter((name) => VERSION_DIR.test(name) && lstatSync(join(absolute, name)).isDirectory())
    .sort((left, right) => Number(left.slice(1)) - Number(right.slice(1)))
  return { root, versions }
}

/**
 * What 认账 can honestly say about one Stage. Two Gates exist in this build, and both judge a fact
 * about the folder rather than a threshold nobody has defined yet:
 *
 *   * `gate:artifact.present` — `paths.script` is a non-empty file. The script a Stage writes is the
 *     one artifact whose identity the descriptor itself declares, so no file name is guessed here.
 *   * `gate:delivery.versioned` — the newest `deliveries/vN/` holds at least one file. Spec §4.8.1
 *     defines a Delivery as that immutable version folder, so this asserts "a Delivery exists",
 *     never "this mp4 is a render result" — which is the guess §4.8.2 refuses to make.
 */
function candidateFor(stage: StageName, dir: string, paths: JsonObject): Candidate {
  if (stage === 'script') {
    const declared = paths.script
    if (!isFilledString(declared)) return { ok: false, reason: 'no-artifact' }
    const absolute = join(dir, declared)
    if (!existsSync(absolute) || !lstatSync(absolute).isFile() || statSync(absolute).size === 0) {
      return { ok: false, reason: 'no-artifact' }
    }
    return { ok: true, gate: 'gate:artifact.present', evidence: [declared], outputs: [declared] }
  }

  if (stage === 'delivery') {
    const { root, versions } = deliveryVersionsIn(
      dir,
      isFilledString(paths.deliveries) ? paths.deliveries : `${DELIVERIES_DIR}/`
    )
    const newest = versions[versions.length - 1]
    if (newest === undefined) return { ok: false, reason: 'no-artifact' }
    const folder = `${root}/${newest}`
    const files = filesIn(join(dir, folder))
    if (files.length === 0) return { ok: false, reason: 'no-artifact' }
    return {
      ok: true,
      gate: 'gate:delivery.versioned',
      evidence: [folder],
      outputs: files.map((name) => `${folder}/${name}`)
    }
  }

  return { ok: false, reason: 'no-gate' }
}

/**
 * One pass over the nine rows: a claim wherever a Gate this build can judge is satisfied, and the
 * reason wherever it is not. Nothing is written here, so both the Dry Run and the write start from
 * exactly the same answer.
 */
function analyzeClaims(
  dir: string,
  paths: JsonObject,
  rows: readonly StageRow[]
): { claims: ClaimedArtifact[]; leftPending: ClaimPendingRow[] } {
  const states = {} as Record<StageName, StageState>
  for (const row of rows) states[row.name] = row.state

  const claims: ClaimedArtifact[] = []
  const leftPending: ClaimPendingRow[] = []
  for (const stage of STAGE_ORDER) {
    if (states[stage].state !== 'pending') {
      leftPending.push({ stage, reason: 'not-pending' })
      continue
    }
    const candidate = candidateFor(stage, dir, paths)
    if (!candidate.ok) {
      leftPending.push({ stage, reason: candidate.reason })
      continue
    }
    // The fingerprint comes from the Stage machine itself, so the row a claim writes is the row the
    // machine would have written, and the next read does not demote it to `stale` on the way in.
    const plan = stagePlan(dir, { stage })
    if (!plan.ok) {
      leftPending.push({ stage, reason: 'fingerprint-unavailable', detail: plan.error.message })
      continue
    }
    claims.push({
      stage,
      gate: candidate.gate,
      evidence: candidate.evidence,
      fingerprint: plan.fingerprint,
      outputs: candidate.outputs.map((path) => outputRef(dir, path))
    })
  }
  return { claims, leftPending }
}

/**
 * 认账 (Spec §4.8.2's 「按既有产物认账」): reads the Episode, asks each of the nine Stages whether a
 * Gate this build can actually judge is satisfied by something already on disk, and answers with
 * the claims and the reasons the rest stay `pending`.
 *
 * A Dry Run by default (ADR-0009). Only `dryRun: false` writes, and what it writes is one row per
 * claim: `succeeded` with the fingerprint the Stage machine computes now, so the claim does not read
 * as `stale` a second later. It never rewrites `deliveries/vN/` — it reads those files to record
 * their hashes and nothing else — and it never moves a Stage that already holds a state.
 */
export function claimArtifacts(input: ClaimArtifactsInput): ClaimArtifactsAnswer {
  if (typeof input.dryRun !== 'undefined' && typeof input.dryRun !== 'boolean') {
    return claimRefusal('claim-request-invalid', 'dryRun is true, false or absent: anything else would guess.')
  }
  const dryRun = input.dryRun !== false
  const requested = typeof input.dir === 'string' ? input.dir.trim() : ''
  if (requested === '') {
    return claimRefusal('claim-directory-missing', '认账 names one Episode folder, and none was given.')
  }
  const dir = resolve(requested)
  if (!existsSync(dir) || !lstatSync(dir).isDirectory()) {
    return claimRefusal('claim-directory-missing', `${requested} is not a folder to read an Episode from.`)
  }

  const read = readEpisode(dir)
  if (!read.ok) return claimRefusal('claim-unreadable', read.error.message)
  if (read.deprecated) {
    return claimRefusal(
      'claim-unreadable',
      `${basename(read.file)} is a deprecated alias and this Episode is read-only until it is migrated (descriptor.migrate, or adopt it).`
    )
  }

  const status = stageStatus(dir)
  if (!status.ok) return claimRefusal('claim-unreadable', status.error.message)

  const paths = isObject(read.descriptor.paths) ? read.descriptor.paths : {}
  const { claims, leftPending } = analyzeClaims(dir, paths, status.stages)

  if (dryRun || claims.length === 0) {
    return {
      ok: true,
      dryRun,
      directory: dir,
      claims,
      leftPending,
      stages: status.stages,
      sha256: read.sha256
    }
  }

  const stages: JsonObject = isObject(read.descriptor.stages) ? { ...read.descriptor.stages } : {}
  for (const claim of claims) {
    stages[claim.stage] = {
      state: 'succeeded',
      runId: adoptedRunId(String(read.descriptor.slug), claim.stage, claim.fingerprint),
      fingerprint: claim.fingerprint,
      outputs: claim.outputs
    }
  }
  const written = writeEpisode(dir, { ...read.descriptor, stages })
  if (!written.ok) return claimRefusal('claim-unwritable', written.error.message)

  // Answered from a fresh read, so the caller sees the table the Stage machine will now report.
  const after = stageStatus(dir)
  return {
    ok: true,
    dryRun,
    directory: dir,
    claims,
    leftPending,
    stages: after.ok ? after.stages : status.stages,
    sha256: written.sha256
  }
}
