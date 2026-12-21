// The read-only project index (ADR-0011, Spec §4.8.1). A person who has been making Episodes long
// before this plugin existed must not lose a folder to it, so the first thing the plugin does with
// `projects/` is look, and the only thing it does with `projects/` is look: no descriptor is
// written, no cache swept, no directory renamed. What a scan learns lives in the plugin's own
// storage, keyed without a publisher (ADR-0002), so a folder install and a published one read the
// same index.
//
// Hidden behind `scanIndex` / `listIndex` / `correctIndex`: the order a folder is classified in, how
// a delivery version differs from a scratch folder, which folders are reproducible and therefore
// untrustworthy to index, how a template differs from an Episode, and how a person's correction
// outranks a guess on every later scan. Callers get entries; they never learn a rule.
//
// A guess is labelled as a guess. `marker` carries the words a console must show beside it, because
// the one outcome ADR-0011 rules out is an index that passes a guess off as a fact.
import type { JsonValue } from 'orca'
import { existsSync, lstatSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

/** The canonical descriptor name (ADR-0003). A scan notes that it is there; it never reads it. */
const DESCRIPTOR_FILE = 'episode.video.json'
/** The retired extension. It answers only because the canonical name was looked for first. */
const ALIAS_SUFFIX = '.chaoai.json'
/** Where Deliveries live, one immutable folder per version (Spec §4.8.1). */
const DELIVERIES_DIR = 'deliveries'
/**
 * A version folder: `v1`, `v12`. `tmp` is a scratch folder, and `v2_superseded_1219` is a version
 * someone retired, so neither counts as one — a Delivery is never rewritten, only superseded.
 */
const VERSION_DIR = /^v[0-9]+$/
/** What the heuristic asks for on the script side: a versioned copy or a versioned script. */
const SCRIPT_REVISION = /^(?:copy_v|script_v)/
/** A template by name, `douyin-mg-template` and every `*-template` beside it. */
const TEMPLATE_SUFFIX = /-template$/
/** A template by shape: it carries a `template/` folder of its own and has no Delivery. */
const TEMPLATE_DIR = 'template'
/** Shared by name: these two point at the engine repository rather than at an Episode. */
const SHARED_SLUGS = new Set(['engine', 'brand'])
/**
 * Folders Spec §4.8.1 keeps out of the index because they are rebuilt, not authored: dependencies
 * and the caches a delivery run leaves behind. Indexed, they would change the index on every run.
 */
const EXCLUDED_SLUGS = new Set(['node_modules', 'cache', 'frame-cache', 'frames-cache'])
/** The words Spec §4.8.1 requires beside a guess; the module owns them so no caller can drop them. */
const GUESS_MARKER = '这是猜的'
/** Where the last scan is remembered, so a console opens without walking the folders again. */
const SNAPSHOT_KEY = 'index.snapshot'
/** Where a person's answers are kept: they outrank the heuristic on every later scan. */
const CORRECTIONS_KEY = 'index.corrections'

/**
 * The three kinds Spec §4.8.1 gives an entry. A `template` is visible so a person can see it and
 * never adoptable; a `shared` entry points at something the Episodes share, not at one of them.
 */
export type IndexKind = 'episode' | 'template' | 'shared'

/**
 * How an entry was decided. `declared`, `alias` and `guessed` are Spec §4.8.1's three discovery
 * tiers; `unrecognized` means no tier matched; `corrected` means a person's answer outranks
 * discovery. Only the first two are facts about the folder; the rest are this build's reading.
 */
export type IndexConfidence = 'declared' | 'alias' | 'guessed' | 'unrecognized' | 'corrected'

/** One folder in `projects/`, as a scan read it. */
export type IndexEntry = {
  /** The folder name, which is the Episode slug until a descriptor says otherwise. */
  slug: string
  kind: IndexKind
  confidence: IndexConfidence
  /**
   * Present only on a `guessed` entry: the words a console must show beside it, so a guess never
   * reads like a fact (Spec §4.8.1).
   */
  marker?: string
  /**
   * What decided the answer, sorted so two scans of one folder read alike: the descriptor file, or
   * the versioned scripts and Delivery versions the heuristic saw. Empty when nothing was found.
   */
  evidence: string[]
  /**
   * Whether M1-2's adopt may write this Episode's descriptor. False for a template, a shared entry
   * and anything the scan could not recognize: adopting a guess would be the migration ADR-0011
   * exists to prevent.
   */
  adoptable: boolean
  /** On a `corrected` entry: the discovery answer a person overruled. */
  correctedFrom?: IndexConfidence
}

/** How many entries fell into each tier, so a console can show a total without a second walk. */
export type IndexCounts = {
  declared: number
  alias: number
  guessed: number
  unrecognized: number
  corrected: number
  episode: number
  template: number
  shared: number
}

/** One scan of one root. */
export type ProjectIndex = {
  /** The root as the caller gave it, so a console can say which folder this index describes. */
  root: string
  /** Every folder in the root that is not excluded, whatever tier it landed in. */
  entries: IndexEntry[]
  counts: IndexCounts
}

/** What a scan or a correction can refuse with; all kebab-case, none naming an owner (ADR-0002). */
export type IndexErrorCode = 'index-root-missing' | 'index-root-unreadable' | 'index-correction-invalid'

export type IndexRefusal = { code: IndexErrorCode; message: string }

export type IndexScanAnswer = { ok: true; index: ProjectIndex } | { ok: false; error: IndexRefusal }

/** `null` until a scan has run: an index that was never taken is not an empty one. */
export type IndexListAnswer =
  | { ok: true; index: ProjectIndex | null }
  | { ok: false; error: IndexRefusal }

export type IndexCorrectAnswer =
  | {
      ok: true
      /** The corrected entry, or `null` when the remembered index does not hold that slug. */
      entry: IndexEntry | null
      /** How many corrections are remembered after this one. */
      corrections: number
    }
  | { ok: false; error: IndexRefusal }

/** The JSON store this module reads: the worker's `orca.storage` (`storage:own`), narrowed. */
export type IndexStore = {
  get(key: string): Promise<JsonValue | null>
  set(key: string, value: JsonValue): Promise<void>
}

/** A person's answers, slug by slug. Applied on every scan, so a rescan cannot undo one. */
type Corrections = { [slug: string]: IndexKind }

/** Byte order, so one folder scans the same way on every machine and in every locale. */
function byName(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

function isKind(value: unknown): value is IndexKind {
  return value === 'episode' || value === 'template' || value === 'shared'
}

function isConfidence(value: unknown): value is IndexConfidence {
  return (
    value === 'declared' ||
    value === 'alias' ||
    value === 'guessed' ||
    value === 'unrecognized' ||
    value === 'corrected'
  )
}

function refusal(code: IndexErrorCode, message: string): IndexRefusal {
  return { code, message }
}

/** Shaped like Orca's host errors, so a panel reads `invalid_params` rather than `action_failed`. */
function invalidParams(message: string): Error {
  return Object.assign(new Error(message), { code: 'invalid_params' })
}

/**
 * A folder Spec §4.8.1 keeps out of the index. A leading dot is tooling state (`.cache`, `.git`),
 * and the named ones are rebuilt by a delivery run; neither is an Episode, so neither is an entry.
 */
function isExcluded(slug: string): boolean {
  return slug.startsWith('.') || EXCLUDED_SLUGS.has(slug)
}

/**
 * The version folder names under `<dir>/deliveries/`, as `deliveries/vN`. Only a full `v<digits>`
 * counts: a scratch `tmp/` and a retired `v2_superseded_…/` are not Deliveries a Gate could pass.
 */
function deliveryVersions(dir: string): string[] {
  const deliveries = join(dir, DELIVERIES_DIR)
  if (!existsSync(deliveries) || !lstatSync(deliveries).isDirectory()) return []
  return readdirSync(deliveries)
    .filter((name) => VERSION_DIR.test(name))
    .sort(byName)
    .map((name) => `${DELIVERIES_DIR}/${name}`)
}

/** The versioned scripts and copies beside a folder's own files: `copy_v1.md`, `script_v3_90s.md`. */
function scriptRevisions(dir: string): string[] {
  return readdirSync(dir)
    .filter((name) => SCRIPT_REVISION.test(name))
    .sort(byName)
}

/** The retired descriptor name in `dir`, if one is there. The canonical name always wins. */
function aliasFile(dir: string): string | undefined {
  return readdirSync(dir)
    .filter((name) => name.endsWith(ALIAS_SUFFIX))
    .sort(byName)[0]
}

function entry(
  slug: string,
  kind: IndexKind,
  confidence: IndexConfidence,
  evidence: string[]
): IndexEntry {
  return {
    slug,
    kind,
    confidence,
    // Spread rather than always present, so a declared entry does not carry an empty label a
    // console could mistake for the guess marker.
    ...(confidence === 'guessed' ? { marker: GUESS_MARKER } : {}),
    evidence,
    // Spec §4.8.1: a template is visible but not adoptable, and neither is a guess the scan could
    // not make at all. Adopting either would be the migration ADR-0011 exists to prevent.
    adoptable: kind === 'episode' && confidence !== 'unrecognized'
  }
}

/**
 * One folder in the root, read in the order Spec §4.8.1 fixes: a descriptor, then the retired
 * alias, then the heuristic, then nothing. The order is the whole point — a folder with both a
 * descriptor and a delivery is declared, not guessed — so it is written once, here.
 *
 * `undefined` for a plain file: a README beside the Episodes is not one of them.
 */
function readFolder(root: string, slug: string): IndexEntry | undefined {
  const dir = join(root, slug)
  const stat = lstatSync(dir)
  if (!stat.isDirectory() && !stat.isSymbolicLink()) return undefined

  // A link is shared, not an Episode of its own: `engine` and `brand` point at the repository. The
  // scan reads nothing through it, so no read of this folder leaves the root.
  if (stat.isSymbolicLink() || SHARED_SLUGS.has(slug)) {
    return {
      slug,
      kind: 'shared',
      confidence: 'unrecognized',
      evidence: stat.isSymbolicLink() ? ['symbolic link'] : [],
      adoptable: false
    }
  }

  const versions = deliveryVersions(dir)
  const revisions = scriptRevisions(dir)
  const kind: IndexKind =
    TEMPLATE_SUFFIX.test(slug) || (existsSync(join(dir, TEMPLATE_DIR)) && versions.length === 0)
      ? 'template'
      : 'episode'

  // ① A descriptor is a declaration: it tells the truth about every other rule, so nothing else
  //    is consulted. Finding it is all a scan does with it — reading one is `descriptor.read`.
  if (existsSync(join(dir, DESCRIPTOR_FILE))) {
    return entry(slug, kind, 'declared', [DESCRIPTOR_FILE])
  }

  // ② The retired extension, which only answers because ① was not there.
  const alias = aliasFile(dir)
  if (alias !== undefined) return entry(slug, kind, 'alias', [alias])

  // ③ The heuristic wants both halves: a Delivery to deliver from and a versioned script to have
  //    delivered. Either one alone is a folder that might be mid-production or already swept.
  const evidence = [...revisions, ...versions].sort(byName)
  if (versions.length > 0 && revisions.length > 0) {
    return entry(slug, kind, 'guessed', evidence)
  }

  // ④ Nothing matched. The folder is still listed, with whatever was found beside it, so a person
  //    can see it and correct it rather than wonder why it vanished.
  return entry(slug, kind, 'unrecognized', evidence)
}

/**
 * A person's answer, in place of the scan's. The evidence stays as the scan found it — a console
 * can still say what the folder holds — but the kind, the confidence and the guess label are the
 * person's, and `correctedFrom` keeps what the scan would have said.
 */
function withCorrection(found: IndexEntry, kind: IndexKind): IndexEntry {
  const correctedFrom =
    found.confidence === 'corrected' ? (found.correctedFrom ?? 'unrecognized') : found.confidence
  return {
    slug: found.slug,
    kind,
    confidence: 'corrected',
    evidence: found.evidence,
    // A person who says a folder is an Episode has recognized it, so it may be adopted.
    adoptable: kind === 'episode',
    correctedFrom
  }
}

function countOf(entries: readonly IndexEntry[]): IndexCounts {
  const counts: IndexCounts = {
    declared: 0,
    alias: 0,
    guessed: 0,
    unrecognized: 0,
    corrected: 0,
    episode: 0,
    template: 0,
    shared: 0
  }
  for (const found of entries) {
    counts[found.confidence] += 1
    counts[found.kind] += 1
  }
  return counts
}

/**
 * Every folder under `root`, classified in Spec §4.8.1's order. Pure read: it lists and stats, and
 * writes no file — the acceptance of that is a mtime and content-hash snapshot taken on both sides.
 */
function scanRoot(root: string, corrections: Corrections): IndexScanAnswer {
  if (typeof root !== 'string' || root === '') {
    return { ok: false, error: refusal('index-root-missing', 'no projects root was given to scan') }
  }
  if (!existsSync(root) || !lstatSync(root).isDirectory()) {
    return {
      ok: false,
      error: refusal('index-root-missing', `${root} is not a folder to scan for Episodes`)
    }
  }

  const entries: IndexEntry[] = []
  try {
    for (const slug of readdirSync(root).sort(byName)) {
      if (isExcluded(slug)) continue
      const found = readFolder(root, slug)
      if (found === undefined) continue
      const correction = corrections[slug]
      entries.push(correction === undefined ? found : withCorrection(found, correction))
    }
  } catch (error: unknown) {
    // A folder that vanished mid-scan is not an Episode count we could stand behind, so the scan
    // refuses rather than reporting a shorter list as the whole truth.
    return {
      ok: false,
      error: refusal('index-root-unreadable', `${root} could not be read: ${String(error)}`)
    }
  }

  return { ok: true, index: { root, entries, counts: countOf(entries) } }
}

/**
 * The corrections a person has made, decoded from a store that may also hold an older build's
 * shape or a hand edit. An answer this build does not have is dropped, not trusted.
 */
function decodeCorrections(stored: JsonValue | null): Corrections {
  if (typeof stored !== 'object' || stored === null || Array.isArray(stored)) return {}
  const decoded: Corrections = {}
  for (const [slug, kind] of Object.entries(stored)) {
    if (isKind(kind)) decoded[slug] = kind
  }
  return decoded
}

function decodeEvidence(stored: JsonValue): string[] | undefined {
  if (!Array.isArray(stored)) return undefined
  const evidence: string[] = []
  for (const item of stored) {
    if (typeof item !== 'string') return undefined
    evidence.push(item)
  }
  return evidence
}

/** One entry back out of the store, or `undefined` when the stored shape is not one this build wrote. */
function decodeEntry(stored: JsonValue | undefined): IndexEntry | undefined {
  if (typeof stored !== 'object' || stored === null || Array.isArray(stored)) return undefined
  const slug = stored.slug
  const kind = stored.kind
  const confidence = stored.confidence
  const adoptable = stored.adoptable
  const evidence = decodeEvidence(stored.evidence ?? null)
  if (typeof slug !== 'string' || !isKind(kind) || !isConfidence(confidence)) return undefined
  if (typeof adoptable !== 'boolean' || evidence === undefined) return undefined
  const marker = stored.marker
  const correctedFrom = stored.correctedFrom
  return {
    slug,
    kind,
    confidence,
    ...(typeof marker === 'string' ? { marker } : {}),
    evidence,
    adoptable,
    ...(isConfidence(correctedFrom) && correctedFrom !== 'corrected' ? { correctedFrom } : {})
  }
}

/**
 * The remembered index, decoded the same way. The counts are recomputed rather than trusted, so a
 * stored tally that disagrees with its own entries cannot show a console two different totals.
 */
function decodeIndex(stored: JsonValue | null): ProjectIndex | null {
  if (typeof stored !== 'object' || stored === null || Array.isArray(stored)) return null
  const root = stored.root
  const storedEntries = stored.entries
  if (typeof root !== 'string' || !Array.isArray(storedEntries)) return null
  const entries: IndexEntry[] = []
  for (const raw of storedEntries) {
    const found = decodeEntry(raw)
    if (found === undefined) return null
    entries.push(found)
  }
  return { root, entries, counts: countOf(entries) }
}

/** What a scan remembers: the folders it read and their answers, and nothing about their contents. */
function knownIndex(index: ProjectIndex): JsonValue {
  return {
    root: index.root,
    entries: index.entries.map((found) => {
      // Written out field by field rather than spread, so what reaches storage is a promise this
      // module keeps on purpose: renaming or dropping a field here is what a later decode notices.
      const stored: { [key: string]: JsonValue } = {
        slug: found.slug,
        kind: found.kind,
        confidence: found.confidence,
        evidence: found.evidence,
        adoptable: found.adoptable
      }
      if (found.marker !== undefined) stored.marker = found.marker
      if (found.correctedFrom !== undefined) stored.correctedFrom = found.correctedFrom
      return stored
    })
  }
}

async function readCorrections(store: IndexStore): Promise<Corrections> {
  return decodeCorrections(await store.get(CORRECTIONS_KEY))
}

/**
 * Reads `root` and remembers the result. `index.scan` in the request table: the caller names the
 * root (the settings' `projectsRoot`), and this module never invents one.
 */
export async function scanIndex(store: IndexStore, root: string): Promise<IndexScanAnswer> {
  const scanned = scanRoot(root, await readCorrections(store))
  if (!scanned.ok) return scanned
  await store.set(SNAPSHOT_KEY, knownIndex(scanned.index))
  return scanned
}

/**
 * The index the last scan remembered, or `null` before the first one. Answers without reading any
 * folder: the folders may since have moved, and a console showing what a person last saw is better
 * than an empty list that looks like the folders are gone.
 */
export async function listIndex(store: IndexStore): Promise<IndexListAnswer> {
  return { ok: true, index: decodeIndex(await store.get(SNAPSHOT_KEY)) }
}

/**
 * Records a person's answer for one folder, and brings the remembered index along so a console
 * shows it without waiting for a rescan. Every later scan applies it too, ahead of the heuristic.
 *
 * Refuses a kind Spec §4.8.1 does not have, rather than storing it: a correction is the one answer
 * the index cannot check for itself, so it must at least be one of the three.
 */
export async function correctIndex(
  store: IndexStore,
  slug: string,
  kind: unknown
): Promise<IndexCorrectAnswer> {
  if (typeof slug !== 'string' || slug === '') {
    throw invalidParams(`no Episode slug was given to correct: ${String(slug)}`)
  }
  if (!isKind(kind)) {
    return {
      ok: false,
      error: refusal(
        'index-correction-invalid',
        `${String(kind)} is not a kind: an Episode is episode, template or shared`
      )
    }
  }

  const corrections = await readCorrections(store)
  const next: Corrections = { ...corrections, [slug]: kind }
  await store.set(CORRECTIONS_KEY, next)

  const remembered = decodeIndex(await store.get(SNAPSHOT_KEY))
  if (remembered === null) {
    return { ok: true, entry: null, corrections: Object.keys(next).length }
  }

  const entries = remembered.entries.map((found) =>
    found.slug === slug ? withCorrection(found, kind) : found
  )
  const corrected = { ...remembered, entries, counts: countOf(entries) }
  await store.set(SNAPSHOT_KEY, knownIndex(corrected))
  return {
    ok: true,
    entry: entries.find((found) => found.slug === slug) ?? null,
    corrections: Object.keys(next).length
  }
}
