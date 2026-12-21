// Spec §4.10's Acceptance Tab and §5's T5: one Episode's dual-track conclusion, judged by a pure
// function over two documents and signed by a person.
//
// The split this module exists to keep is the one the ticket names: the *thresholds* belong to the
// Preset's `gates/` file (Spec §4.4.1), the *readings* belong to whoever measured the Episode (the
// `qa` Stage's Provider, or the old `verify_v3_delivery.py` while it is still the gold standard),
// and the *conclusion* is computed here every time it is asked for. No threshold appears in this
// file: `judgeAcceptance` takes the Preset's document as data, so editing that Preset changes a
// verdict without a line of code moving.
//
// Two hard doors, both from the ticket:
//   * A Gate nobody measured is not a Gate that passed. Its row says `not-measured`, and the
//     conclusion says `incomplete` instead of inventing a zero.
//   * Machine Gates all passing is *not* an Acceptance. `passed` requires every Gate-severity check
//     to pass **and** every human review item to be signed, which is the one line this module must
//     never lose: `verdictOf` is where that door lives.
//
// Storage discipline (Spec §4.8.1's, applied to Acceptance): the Episode folder is read and never
// written. A signoff and the last recorded conclusion live in the plugin's own storage
// (`storage:own`), so Episode cleanups cannot take them and two Episodes cannot share one signature.
// ADR-0002: no storage key carries a publisher or an owner.
import type { JsonValue } from 'orca'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { readEpisode, type JsonObject } from './descriptor.ts'
import { listIndex } from './index.ts'

/**
 * The Review Desk's address (Spec §4.10's 双轨审片). The panel opens exactly this and nothing else:
 * playback and 圈注 stay in the browser, and this plugin never guesses another port.
 */
export const REVIEW_DESK_URL = 'http://127.0.0.1:4736'

/** The six machine Gates of the 「超AI」V3 Preset, in the order the Acceptance draws them. */
export const GATE_ORDER = ['A1', 'A2', 'A3', 'A4', 'A5', 'A6'] as const

export type AcceptanceGateId = (typeof GATE_ORDER)[number]

const GATE_IDS: readonly string[] = GATE_ORDER

/**
 * What a reading is counted in. The unit is the Preset's, not this module's: it decides how the
 * panel prints a number (`0.61` as `61%`, `-14.5` as `-14.5 LUFS`) and nothing else.
 */
export type GateUnit = 'ratio' | 'percent' | 'ms' | 's' | 'LUFS' | 'dBTP' | 'count' | 'chars'

const UNITS: readonly GateUnit[] = ['ratio', 'percent', 'ms', 's', 'LUFS', 'dBTP', 'count', 'chars']

/** How a reading is compared: at least the threshold, at most it, or exactly it (± tolerance). */
export type CheckCompare = 'min' | 'max' | 'exact'

const COMPARES: readonly CheckCompare[] = ['min', 'max', 'exact']

/** One threshold one Gate compares, as the Preset's `gates/` file states it. */
export type GateCheck = {
  /** The name the reading document must carry. The bridge between measure and judge. */
  metric: string
  /** One line a person reads next to the number. */
  label: string
  unit: GateUnit
  compare: CheckCompare
  threshold: number
  /** Slack in the check's own unit: a `min` floor moves down, a `max` ceiling moves up. */
  tolerance: number
}

/** One Gate: a title, where its evidence is, and the checks that together make it pass. */
export type AcceptanceGate = {
  id: AcceptanceGateId
  title: string
  /** `advisory` is shown and never blocks the conclusion (Spec §4.4.1's severity). */
  severity: 'gate' | 'advisory'
  /** Paths a person can open, and where the numbers above came from. */
  evidence: string[]
  checks: GateCheck[]
}

/** One item only a person can answer (the script's H1–H3). Declared by the Preset, never here. */
export type ReviewItem = { id: string; label: string }

/** The Preset's `gates/` document: thresholds, evidence and review items, all of them data. */
export type GatesFile = { preset: { id: string; version: string }; gates: AcceptanceGate[]; review: ReviewItem[] }

/**
 * What a measurement run wrote, and who wrote it. `metrics` is keyed by the Preset's `metric`
 * names, so the same document can be produced by this plugin's `qa` Port or by the old script.
 */
export type ReadingsFile = { source: string; measuredAt: string; metrics: Record<string, number> }

/** A person's signatures for one Episode: item id → when it was signed. */
export type Signoff = Record<string, { signedAt: string }>

/** One check's verdict: the threshold, the reading, the room left, and whether it cleared it. */
export type CheckVerdict = GateCheck & {
  actual: number | null
  /**
   * The margin on the passing side of the bound, in the check's own unit: `0.06` for 61% against a
   * 55% floor. Always non-negative for a pass, so a red row reads as the shortfall.
   */
  delta: number | null
  passed: boolean
  /** Present only when the reading document has no number for this metric. */
  note?: 'not-measured'
}

export type GateVerdict = {
  id: AcceptanceGateId
  title: string
  severity: 'gate' | 'advisory'
  passed: boolean
  evidence: string[]
  checks: CheckVerdict[]
}

export type ReviewVerdict = ReviewItem & { signed: boolean; signedAt: string | null }

/**
 * `passed` needs both tracks. `awaiting-review` is the case the ticket makes explicit: every machine
 * Gate passed and a person has not signed yet. `incomplete` is nobody having measured.
 */
export type AcceptanceVerdict = 'passed' | 'awaiting-review' | 'failed' | 'incomplete'

export type AcceptanceReport = {
  verdict: AcceptanceVerdict
  /** Every Gate-severity check passed *and* was measured. Still not the whole answer. */
  machinePassed: boolean
  reviewSigned: boolean
  gates: GateVerdict[]
  review: ReviewVerdict[]
  /** The ids that block, in Gate order: what a person has to fix before anything else can pass. */
  blocking: AcceptanceGateId[]
}

/** A Preset file is data: a document this module cannot read is a reason, never a half-judged Gate. */
type Parsed<T> = { ok: true } & T | { ok: false; reason: string }

function unreadable(reason: string): { ok: false; reason: string } {
  return { ok: false, reason }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function filledString(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== ''
}

function finiteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

/** Keys this build knows, so a Preset written for a later schema is refused instead of half-read. */
function unknownKeys(value: Record<string, unknown>, known: readonly string[], where: string): string | undefined {
  const extra = Object.keys(value).filter((key) => !known.includes(key)).sort()
  return extra.length > 0 ? `${where} has unknown key(s): ${extra.join(', ')}.` : undefined
}

function parseCheck(value: unknown, where: string): { ok: true; check: GateCheck } | { ok: false; reason: string } {
  if (!isObject(value)) return unreadable(`${where} is not an object.`)
  const extra = unknownKeys(value, ['metric', 'label', 'unit', 'compare', 'threshold', 'tolerance'], where)
  if (extra !== undefined) return unreadable(extra)
  if (!filledString(value.metric)) return unreadable(`${where}.metric is required.`)
  if (!filledString(value.label)) return unreadable(`${where}.label is required.`)
  if (typeof value.unit !== 'string' || !(UNITS as readonly string[]).includes(value.unit)) {
    return unreadable(`${where}.unit must be one of ${UNITS.join(', ')}.`)
  }
  if (typeof value.compare !== 'string' || !(COMPARES as readonly string[]).includes(value.compare)) {
    return unreadable(`${where}.compare must be one of ${COMPARES.join(', ')}.`)
  }
  if (!finiteNumber(value.threshold)) return unreadable(`${where}.threshold must be a number.`)
  const tolerance = value.tolerance === undefined ? 0 : value.tolerance
  if (!finiteNumber(tolerance) || tolerance < 0) return unreadable(`${where}.tolerance must be a number >= 0.`)
  return {
    ok: true,
    check: {
      metric: value.metric,
      label: value.label,
      unit: value.unit as GateUnit,
      compare: value.compare as CheckCompare,
      threshold: value.threshold,
      tolerance
    }
  }
}

function parseGate(value: unknown, where: string): { ok: true; gate: AcceptanceGate } | { ok: false; reason: string } {
  if (!isObject(value)) return unreadable(`${where} is not an object.`)
  const extra = unknownKeys(value, ['id', 'title', 'severity', 'evidence', 'checks'], where)
  if (extra !== undefined) return unreadable(extra)
  if (typeof value.id !== 'string' || !GATE_IDS.includes(value.id)) {
    return unreadable(`${where}.id must be one of ${GATE_IDS.join(', ')}.`)
  }
  if (!filledString(value.title)) return unreadable(`${where}.title is required.`)
  const severity = value.severity === undefined ? 'gate' : value.severity
  if (severity !== 'gate' && severity !== 'advisory') return unreadable(`${where}.severity is gate or advisory.`)
  const evidence = value.evidence === undefined ? [] : value.evidence
  if (!Array.isArray(evidence) || !evidence.every(filledString)) {
    return unreadable(`${where}.evidence must be a list of paths.`)
  }
  if (!Array.isArray(value.checks) || value.checks.length === 0) {
    return unreadable(`${where}.checks must be a non-empty list.`)
  }
  const checks: GateCheck[] = []
  for (const [index, raw] of value.checks.entries()) {
    const parsed = parseCheck(raw, `${where}.checks[${index}]`)
    if (!parsed.ok) return parsed
    // Two checks may share a metric (a floor and a ceiling on one number), never one comparison.
    if (checks.some((check) => check.metric === parsed.check.metric && check.compare === parsed.check.compare)) {
      return unreadable(`${where}.checks compares ${parsed.check.metric} twice the same way.`)
    }
    checks.push(parsed.check)
  }
  return {
    ok: true,
    gate: { id: value.id as AcceptanceGateId, title: value.title, severity, evidence, checks }
  }
}

/**
 * The Preset's `gates/` document, validated the way Spec §4.4.1 says a Preset file is: unknown keys
 * refused, ids from the closed set, and every Gate numbering itself once.
 */
export function parseGatesFile(value: unknown): Parsed<{ gates: GatesFile }> {
  if (!isObject(value)) return unreadable('the Gate file is not an object.')
  const extra = unknownKeys(value, ['preset', 'gates', 'review'], 'the Gate file')
  if (extra !== undefined) return unreadable(extra)
  if (!isObject(value.preset)) return unreadable('preset is required: the file names the Preset it belongs to.')
  const presetExtra = unknownKeys(value.preset, ['id', 'version'], 'preset')
  if (presetExtra !== undefined) return unreadable(presetExtra)
  if (!filledString(value.preset.id)) return unreadable('preset.id is required.')
  if (!filledString(value.preset.version)) return unreadable('preset.version is required.')
  if (!Array.isArray(value.gates) || value.gates.length === 0) return unreadable('gates must be a non-empty list.')

  const gates: AcceptanceGate[] = []
  for (const [index, raw] of value.gates.entries()) {
    const parsed = parseGate(raw, `gates[${index}]`)
    if (!parsed.ok) return parsed
    if (gates.some((gate) => gate.id === parsed.gate.id)) return unreadable(`gates names ${parsed.gate.id} twice.`)
    gates.push(parsed.gate)
  }

  const review: ReviewItem[] = []
  const rawReview = value.review === undefined ? [] : value.review
  if (!Array.isArray(rawReview)) return unreadable('review must be a list of items.')
  for (const [index, raw] of rawReview.entries()) {
    const where = `review[${index}]`
    if (!isObject(raw)) return unreadable(`${where} is not an object.`)
    const reviewedExtra = unknownKeys(raw, ['id', 'label'], where)
    if (reviewedExtra !== undefined) return unreadable(reviewedExtra)
    if (!filledString(raw.id)) return unreadable(`${where}.id is required.`)
    if (!filledString(raw.label)) return unreadable(`${where}.label is required.`)
    if (review.some((item) => item.id === raw.id)) return unreadable(`review names ${raw.id} twice.`)
    review.push({ id: raw.id, label: raw.label })
  }

  return {
    ok: true,
    gates: { preset: { id: value.preset.id, version: value.preset.version }, gates, review }
  }
}

/**
 * The reading document a measurement run wrote. `metrics` is an open bag on purpose — the metric
 * names are the Preset's — but every value is a finite number, so a Gate can never compare prose.
 */
export function parseReadings(value: unknown): Parsed<{ readings: ReadingsFile }> {
  if (!isObject(value)) return unreadable('the reading document is not an object.')
  const extra = unknownKeys(value, ['source', 'measuredAt', 'metrics'], 'the reading document')
  if (extra !== undefined) return unreadable(extra)
  if (!filledString(value.source)) return unreadable('source is required: it names what measured this.')
  if (!filledString(value.measuredAt)) return unreadable('measuredAt is required.')
  if (!isObject(value.metrics)) return unreadable('metrics must be an object of numbers.')
  const metrics: Record<string, number> = {}
  for (const key of Object.keys(value.metrics).sort()) {
    if (!filledString(key)) return unreadable('metrics has an empty name.')
    const actual = value.metrics[key]
    if (!finiteNumber(actual)) return unreadable(`metrics.${key} is not a number.`)
    metrics[key] = actual
  }
  return { ok: true, readings: { source: value.source, measuredAt: value.measuredAt, metrics } }
}

/** Signoffs are storage's, so an older or hand-edited bag decodes to whatever it can still honour. */
export function decodeSignoff(stored: JsonValue | null | undefined): Record<string, Signoff> {
  if (!isObject(stored)) return {}
  const decoded: Record<string, Signoff> = {}
  for (const slug of Object.keys(stored)) {
    const bag = stored[slug]
    if (!isObject(bag)) continue
    const signoff: Signoff = {}
    for (const item of Object.keys(bag)) {
      const entry = bag[item]
      if (isObject(entry) && filledString(entry.signedAt)) signoff[item] = { signedAt: entry.signedAt }
    }
    decoded[slug] = signoff
  }
  return decoded
}

/** Rounds a margin so a float difference cannot print as a 15-digit shortfall. */
function round(value: number): number {
  return Math.round(value * 1e6) / 1e6
}

/**
 * The bound a check compares against, after its tolerance: a `min` floor moves down by the slack, a
 * `max` ceiling moves up by it, and an `exact` value keeps its own band on both sides.
 */
function boundOf(check: GateCheck): number {
  if (check.compare === 'min') return check.threshold - check.tolerance
  if (check.compare === 'max') return check.threshold + check.tolerance
  return check.threshold
}

/** How far a reading sits on the passing side of its bound; negative is the shortfall. */
function marginOf(check: GateCheck, actual: number): number {
  const bound = boundOf(check)
  if (check.compare === 'min') return actual - bound
  if (check.compare === 'max') return bound - actual
  return check.tolerance - Math.abs(actual - check.threshold)
}

function judgeCheck(check: GateCheck, actual: number | undefined): CheckVerdict {
  if (actual === undefined) {
    return { ...check, actual: null, delta: null, passed: false, note: 'not-measured' }
  }
  const margin = marginOf(check, actual)
  const passed =
    check.compare === 'exact' ? Math.abs(actual - check.threshold) <= check.tolerance + 1e-9 : margin >= -1e-9
  return { ...check, actual, delta: round(margin), passed }
}

/**
 * Spec §4.10's conclusion, both tracks at once. This is the one place `passed` can be produced, and
 * it is produced only when the machine track is fully measured and fully green *and* the human track
 * is fully signed.
 */
export function judgeAcceptance(input: {
  gates: GatesFile
  readings: ReadingsFile | null
  signoff: Signoff
}): AcceptanceReport {
  const metrics = input.readings?.metrics ?? {}
  const gates: GateVerdict[] = input.gates.gates.map((gate) => {
    const checks = gate.checks.map((check) => judgeCheck(check, metrics[check.metric]))
    return {
      id: gate.id,
      title: gate.title,
      severity: gate.severity,
      passed: checks.every((check) => check.passed),
      evidence: [...gate.evidence],
      checks
    }
  })
  const review: ReviewVerdict[] = input.gates.review.map((item) => {
    const signed = input.signoff[item.id]
    return { ...item, signed: signed !== undefined, signedAt: signed?.signedAt ?? null }
  })

  const chose = gates.filter((gate) => gate.severity === 'gate')
  const blocking = chose.filter((gate) => !gate.passed).map((gate) => gate.id)
  /** A check that was measured and came out under its bound: something to fix, not to measure. */
  const shortOfABound = chose.some((gate) => gate.checks.some((check) => check.actual !== null && !check.passed))
  const measured = chose.every((gate) => gate.checks.every((check) => check.actual !== null))
  const reviewSigned = review.every((item) => item.signed)
  const machinePassed = blocking.length === 0 && measured

  // A Gate that failed and a Gate nobody measured are different answers, so they get different
  // verdicts: `failed` is something to fix, `incomplete` is something to measure first.
  let verdict: AcceptanceVerdict
  if (shortOfABound) verdict = 'failed'
  else if (!measured) verdict = 'incomplete'
  else if (!reviewSigned) verdict = 'awaiting-review'
  else verdict = 'passed'

  return { verdict, machinePassed, reviewSigned, gates, review, blocking }
}

/** The plugin's JSON store (`storage:own`), narrowed the way src/index.ts narrows it. */
export type AcceptanceStorage = {
  get(key: string): Promise<JsonValue | null>
  set(key: string, value: JsonValue): Promise<void>
}

/** ADR-0002: the keys name the domain, never a publisher and never the install source. */
const SIGNOFF_KEY = 'acceptance.signoff'
const RECORD_KEY = 'acceptance.record'
/** How many frames one Acceptance hands a 360px panel, and how much of one it will carry. */
const MAX_FRAMES = 4
const MAX_FRAME_BYTES = 256 * 1024

/** A frame the panel can draw: bytes as `data:`, because ADR-0007's bridge passes bytes, not paths. */
export type AcceptanceFrame = { name: string; mediaType: string; bytes: number; dataUrl: string }

/** What the last recorded conclusion said, so a restart still knows what the last run found. */
export type AcceptanceRecord = {
  at: string
  verdict: AcceptanceVerdict
  machinePassed: boolean
  reviewSigned: boolean
}

export type AcceptanceErrorCode =
  | 'no-episode'
  | 'episode-unreadable'
  | 'gates-missing'
  | 'gates-invalid'
  | 'readings-invalid'
  | 'review-item-unknown'

export type AcceptanceRefusal = { code: AcceptanceErrorCode; message: string }

export type AcceptanceAnswer =
  | {
      ok: true
      episode: { slug: string; title: string; dir: string }
      preset: { id: string; version: string }
      /** The Preset file this conclusion came from, so a person can read the thresholds it used. */
      gatesFile: string
      readings: { path: string; source: string; measuredAt: string } | null
      report: AcceptanceReport
      recorded: AcceptanceRecord | null
      frames: AcceptanceFrame[]
      /** Files in the frames folder this build could not draw, each with the reason. */
      unreadableFrames: { name: string; reason: string }[]
      reviewDesk: { url: string }
    }
  | { ok: false; error: AcceptanceRefusal }

export type AcceptanceSignAnswer =
  | { ok: true; item: string; signed: boolean }
  | { ok: false; error: AcceptanceRefusal }


function refusal(code: AcceptanceErrorCode, message: string): { ok: false; error: AcceptanceRefusal } {
  return { ok: false, error: { code, message } }
}

/** The Episode, its Preset file and that file's parsed content: everything but the readings. */
type Opened =
  | {
      ok: true
      dir: string
      slug: string
      title: string
      preset: { id: string; version: string }
      gatesFile: string
      gates: GatesFile
      /** The Episode's own settings, read once here so no caller reads the descriptor again. */
      settings: JsonObject
    }
  | { ok: false; error: AcceptanceRefusal }

/** The settings a Episode uses to find its Acceptance documents, with Spec-shaped defaults. */
function pathSetting(settings: JsonObject, key: string, fallback: string): string {
  const value = settings[key]
  return filledString(value) ? value : fallback
}

function settingsOf(descriptor: JsonObject): JsonObject {
  const settings = descriptor.settings
  if (typeof settings !== 'object' || settings === null || Array.isArray(settings)) return {}
  return settings as JsonObject
}

/**
 * Reads one Episode's descriptor and the Preset file it points at. A Preset's `gates/` file is the
 * only place a threshold lives, so a missing or unreadable one is refused here rather than judged
 * against a default this build would have invented.
 */
function openEpisode(dir: string): Opened {
  const read = readEpisode(dir)
  if (!read.ok) return refusal('episode-unreadable', read.error.message)

  const descriptor = read.descriptor
  const settings = settingsOf(descriptor)
  const preset = typeof descriptor.preset === 'object' && descriptor.preset !== null ? (descriptor.preset as JsonObject) : {}
  const presetId = filledString(preset.id) ? preset.id : 'unknown'
  const presetVersion = filledString(preset.version) ? preset.version : '0.0.0'

  const gatesFile = resolve(dir, pathSetting(settings, 'acceptance.gates', `presets/${presetId}/gates/a1-a6.json`))
  if (!existsSync(gatesFile)) {
    return refusal(
      'gates-missing',
      `${gatesFile} is not there. A Gate's threshold belongs to the Preset, so no Acceptance can be judged without it.`
    )
  }

  let parsed: Parsed<{ gates: GatesFile }>
  try {
    parsed = parseGatesFile(JSON.parse(readFileSync(gatesFile, 'utf8')))
  } catch (error) {
    return refusal('gates-invalid', `${gatesFile} is not JSON: ${String(error)}`)
  }
  if (!parsed.ok) return refusal('gates-invalid', `${gatesFile}: ${parsed.reason}`)

  return {
    ok: true,
    dir,
    slug: filledString(descriptor.slug) ? descriptor.slug : 'unknown',
    title: filledString(descriptor.title) ? descriptor.title : '',
    preset: { id: presetId, version: presetVersion },
    gatesFile,
    gates: parsed.gates,
    settings
  }
}

/** The reading document, or `null` when the Episode has none yet. */
function readReadings(
  opened: Extract<Opened, { ok: true }>,
  settings: JsonObject
): { ok: true; readings: ReadingsFile; path: string } | { ok: true; readings: null; path: string } | { ok: false; error: AcceptanceRefusal } {
  const path = resolve(opened.dir, pathSetting(settings, 'acceptance.readings', 'qa/acceptance-readings.json'))
  if (!existsSync(path)) return { ok: true, readings: null, path }
  let parsed: Parsed<{ readings: ReadingsFile }>
  try {
    parsed = parseReadings(JSON.parse(readFileSync(path, 'utf8')))
  } catch (error) {
    return refusal('readings-invalid', `${path} is not JSON: ${String(error)}`)
  }
  if (!parsed.ok) return refusal('readings-invalid', `${path}: ${parsed.reason}`)
  return { ok: true, readings: parsed.readings, path }
}

/** A PNG or JPEG by its own first bytes; anything else is not a frame this panel can draw (D2). */
function mediaTypeOf(bytes: Uint8Array): 'image/png' | 'image/jpeg' | null {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return 'image/png'
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg'
  return null
}

/**
 * The frames the Tab draws beside the Gates. D2's finding is why they travel as `data:` URLs: the
 * HTML panel's `<img>` accepts them and a components panel's `Image` does not. Bounded on purpose
 * (D2 §3's budget) — a list of a whole Episode would put the panel's main thread under water.
 */
function readFrames(opened: Extract<Opened, { ok: true }>, settings: JsonObject): {
  frames: AcceptanceFrame[]
  unreadable: { name: string; reason: string }[]
} {
  const folder = resolve(opened.dir, pathSetting(settings, 'acceptance.frames', 'qa/frames/'))
  if (!existsSync(folder)) return { frames: [], unreadable: [] }

  const frames: AcceptanceFrame[] = []
  const unreadable: { name: string; reason: string }[] = []
  for (const name of [...readdirSync(folder)].sort()) {
    if (frames.length >= MAX_FRAMES) break
    const path = join(folder, name)
    if (!statSync(path).isFile()) continue
    if (!/\.(?:png|jpe?g)$/i.test(name)) {
      unreadable.push({ name, reason: 'not a png or jpeg image' })
      continue
    }
    if (statSync(path).size > MAX_FRAME_BYTES) {
      unreadable.push({ name, reason: `larger than ${MAX_FRAME_BYTES} bytes` })
      continue
    }
    const content = readFileSync(path)
    const mediaType = mediaTypeOf(content)
    if (mediaType === null) {
      unreadable.push({ name, reason: 'not a png or jpeg image' })
      continue
    }
    frames.push({
      name,
      mediaType,
      bytes: content.length,
      dataUrl: `data:${mediaType};base64,${Buffer.from(content).toString('base64')}`
    })
  }
  return { frames, unreadable }
}

/** The remembered index's first Episode, which is what the console means when it names no folder. */
async function firstIndexedEpisode(storage: AcceptanceStorage): Promise<string | null> {
  const listed = await listIndex(storage)
  if (!listed.ok || listed.index === null) return null
  const entry = listed.index.entries.find((one) => one.kind === 'episode')
  return entry === undefined ? null : resolve(listed.index.root, entry.slug)
}

const VERDICTS: readonly AcceptanceVerdict[] = ['passed', 'awaiting-review', 'failed', 'incomplete']

function recordOf(stored: JsonValue | null | undefined, slug: string): AcceptanceRecord | null {
  if (typeof stored !== 'object' || stored === null || Array.isArray(stored)) return null
  const entry = (stored as Record<string, JsonValue>)[slug]
  if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) return null
  const record = entry as Record<string, JsonValue>
  if (typeof record.at !== 'string' || typeof record.verdict !== 'string') return null
  // Storage is a JSON bag a hand edit can reach: a verdict this build does not have is no record.
  const verdict = VERDICTS.find((one) => one === record.verdict)
  if (verdict === undefined) return null
  return {
    at: record.at,
    verdict,
    machinePassed: record.machinePassed === true,
    reviewSigned: record.reviewSigned === true
  }
}

/**
 * `acceptance.get`: judge one Episode and answer what a person needs. Costs no write, so the Tab
 * asks on every open; `dir` may be left out, and then the remembered index's first Episode answers.
 */
export async function readAcceptance(
  dir: string | undefined,
  storage: AcceptanceStorage
): Promise<AcceptanceAnswer> {
  const resolved = filledString(dir) ? resolve(dir) : await firstIndexedEpisode(storage)
  if (resolved === null) {
    return refusal('no-episode', 'No Episode is on record yet: scan a projects folder, then the Acceptance of its first Episode lands here.')
  }
  const opened = openEpisode(resolved)
  if (!opened.ok) return opened

  const readings = readReadings(opened, opened.settings)
  if (!readings.ok) return readings

  const signoff = decodeSignoff(await storage.get(SIGNOFF_KEY))[opened.slug] ?? {}
  const report = judgeAcceptance({ gates: opened.gates, readings: readings.readings, signoff })
  const { frames, unreadable } = readFrames(opened, opened.settings)

  return {
    ok: true,
    episode: { slug: opened.slug, title: opened.title, dir: opened.dir },
    preset: opened.preset,
    gatesFile: opened.gatesFile,
    readings:
      readings.readings === null
        ? null
        : { path: readings.path, source: readings.readings.source, measuredAt: readings.readings.measuredAt },
    report,
    recorded: recordOf(await storage.get(RECORD_KEY), opened.slug),
    frames,
    unreadableFrames: unreadable,
    reviewDesk: { url: REVIEW_DESK_URL }
  }
}

/**
 * `acceptance.judge`: the Tab's 重跑 Gate. The same judgment as `acceptance.get`, and then the
 * conclusion is recorded in the plugin's storage — the only place a conclusion may live, because the
 * Episode folder is a snapshot this plugin reads.
 */
export async function recordAcceptance(dir: string | undefined, storage: AcceptanceStorage): Promise<AcceptanceAnswer> {
  const answer = await readAcceptance(dir, storage)
  if (!answer.ok) return answer

  const at = new Date().toISOString()
  const stored = await storage.get(RECORD_KEY)
  const records = typeof stored === 'object' && stored !== null && !Array.isArray(stored) ? (stored as Record<string, JsonValue>) : {}
  const record: AcceptanceRecord = {
    at,
    verdict: answer.report.verdict,
    machinePassed: answer.report.machinePassed,
    reviewSigned: answer.report.reviewSigned
  }
  await storage.set(RECORD_KEY, { ...records, [answer.episode.slug]: { ...record } })
  return { ...answer, recorded: record }
}

/**
 * `acceptance.sign`: one human review item, in the plugin's storage only. The machine stamps the
 * time, so a caller cannot backdate a signature; an item the Preset does not declare is refused
 * rather than remembered, because a signature nothing reads is a lie about the Acceptance.
 */
export async function signReviewItem(
  dir: string | undefined,
  item: string,
  signed: boolean,
  storage: AcceptanceStorage
): Promise<AcceptanceSignAnswer> {
  const resolved = filledString(dir) ? resolve(dir) : await firstIndexedEpisode(storage)
  if (resolved === null) {
    return refusal('no-episode', 'No Episode is on record yet: scan a projects folder before signing a review item.')
  }
  const opened = openEpisode(resolved)
  if (!opened.ok) return opened
  if (!opened.gates.review.some((one) => one.id === item)) {
    return refusal(
      'review-item-unknown',
      `${opened.gatesFile} declares no review item ${item}; one of ${opened.gates.review.map((one) => one.id).join(', ')} is what a person can sign.`
    )
  }

  const signoffs = decodeSignoff(await storage.get(SIGNOFF_KEY))
  const current = { ...(signoffs[opened.slug] ?? {}) }
  if (signed) current[item] = { signedAt: new Date().toISOString() }
  else delete current[item]

  const next: Record<string, JsonValue> = { ...signoffs }
  if (Object.keys(current).length === 0) delete next[opened.slug]
  else next[opened.slug] = current
  await storage.set(SIGNOFF_KEY, next)
  return { ok: true, item, signed }
}

