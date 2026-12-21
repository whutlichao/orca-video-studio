// The three-way merge is the only thing standing between an outside write and a draft (Spec §4.8.4,
// ADR-0008). Orca hands a custom editor frame no file path and no file system, so a disk change, a
// draft and the value both started from meet in `orca.document.session()`'s
// `merge(base, outside, mine)` and nowhere else. This module hides one decision behind that small
// interface: which row an edit belongs to, which is always a Shot's `id` or a Note's `id` and never
// an array position.
//
// Two consequences the spec names, both enforced here rather than left to a caller: a field both
// sides changed is recorded and kept as `mine`, never silently chosen; and while any conflict stands
// unresolved the session is given no edit to write, so a conflict cannot be answered by a save.
// Each side is the whole file, so a table a side does not carry means that side removed those rows —
// a Note keeps its number as a `deleted` tombstone, a Shot simply goes.
//
// The merge itself is a pure function — no file system, no network, no host — so `M2-2` and the D4
// probe can reuse it as it is (Issue #13).
import type { JsonValue } from 'orca'
import type { EditorContent, OrcaFrameApi } from 'orca/frame'

/** A JSON object: what a `review/state.json` or an Episode descriptor holds. */
export type JsonObject = { [key: string]: JsonValue }
/** A document the merge understands: the top-level fields plus the two id-keyed tables. */
export type MergeDocument = JsonObject
/** One Shot or Note row. Its `id` is the only thing that decides which row it is. */
export type MergeRow = JsonObject & { id: string }
/** The two tables Spec §4.8.4 aligns by id: the Shot table and the Note table. */
export type MergeTable = 'shots' | 'notes'
/** What a person can decide about one conflict: keep the tab's value, or take the disk's. */
export type MergeResolution = 'mine' | 'outside'

/**
 * One field of one row that both sides changed. `table` + `id` + `field` is the whole address, so an
 * editor can list conflicts and hand back a decision for exactly one of them.
 *
 * `deleted` is how the two tables answer presence: a row one side removed while the other side
 * changed it. `base`/`outside`/`mine` are the three values the editor shows side by side.
 */
export type MergeConflict = {
  table: MergeTable
  id: string
  field: string
  base: JsonValue | undefined
  outside: JsonValue | undefined
  mine: JsonValue | undefined
  /** Set on a conflict a supplied resolution settled; absent means a person still has to decide. */
  resolution?: MergeResolution
}

/** What a merge found: the document to keep in the tab, and what still needs a person. */
export type MergeReport = {
  document: MergeDocument
  /** Fields both sides changed that nobody has decided yet. Non-empty ⇒ nothing may be written. */
  conflicts: MergeConflict[]
  /** Conflicts a supplied resolution settled, carrying the action that settled each one. */
  settled: MergeConflict[]
}

/** Decisions to apply, keyed by `mergeConflictKey`: the editor's per-conflict resolution entries. */
export type MergeOptions = { resolutions?: Readonly<Record<string, MergeResolution>> }

/** The address of one conflict, and the key a resolution is filed under. */
export function mergeConflictKey(conflict: Pick<MergeConflict, 'table' | 'id' | 'field'>): string {
  return `${conflict.table}/${conflict.id}/${conflict.field}`
}

/** Spec §4.8.4's own signature, for callers that want the document and not the conflict list. */
export function merge(base: MergeDocument, outside: MergeDocument, mine: MergeDocument): MergeDocument {
  return mergeDocuments(base, outside, mine).document
}

/**
 * The three-way merge. Rows are aligned by `id` in both tables; a new id from either side is kept; a
 * row's fields are merged one by one and a field both sides changed is a conflict that keeps `mine`.
 * Top-level fields keep `mine` when both sides changed them. `schemaVersion` takes the higher side,
 * and an outside bump keeps the tab's edits while the fields the newer structure added are aligned
 * in. Both tables come out sorted by id, so the same three inputs are always the same document.
 */
export function mergeDocuments(
  base: MergeDocument,
  outside: MergeDocument,
  mine: MergeDocument,
  options: MergeOptions = {}
): MergeReport {
  const collected: Collector = { conflicts: [], settled: [] }
  const sides: Sides = { base, outside, mine }
  const context: MergeContext = { resolutions: options.resolutions, collector: collected }
  const document: MergeDocument = {}

  for (const key of unionKeys(base, outside, mine)) {
    if (key === 'shots' || key === 'notes') {
      document[key] = mergeTable(key, sides, context)
      continue
    }
    if (key === 'schemaVersion') {
      const version = Math.max(numberOf(base[key]), numberOf(outside[key]), numberOf(mine[key]))
      if (version > 0) document[key] = version
      continue
    }
    // Top-level fields keep `mine` when both sides changed them (Spec §4.8.4). When only one side
    // changed a field, that side is taken: otherwise an outside write could never move a counter or
    // a timestamp, and `outside` would be silently pinned to whatever the tab holds.
    const before = base[key]
    const taken = same(mine[key], before) ? outside[key] : mine[key]
    if (taken !== undefined) document[key] = taken
  }

  return { document, conflicts: collected.conflicts, settled: collected.settled }
}

/** Thrown from a session's `merge` when conflicts stand, which is how Orca is given no edit to write. */
export class MergeConflictError extends Error {
  readonly code = 'merge-conflict'
  readonly conflicts: readonly MergeConflict[]

  constructor(conflicts: readonly MergeConflict[]) {
    super(`merge refused: ${conflicts.length} field(s) changed on both sides, so nothing was written`)
    this.name = 'MergeConflictError'
    this.conflicts = conflicts
  }
}

/** The one host call this module needs: a custom editor frame's document session (Spec §4.8.4). */
export type MergeHost = Pick<OrcaFrameApi, 'document'>

export type MergeSaveResult =
  | { status: 'applied' }
  | { status: 'conflicted'; conflicts: readonly MergeConflict[] }

/**
 * An editor's side of the merge: the document to draw, the conflicts to show, and a save that writes
 * nothing while one stands. `change` is the editor's own edit; `resolve` files one conflict's
 * decision; `save` is the only call that reaches `applyEdit`.
 */
export type MergeHandler = {
  readonly document: MergeDocument
  readonly conflicts: readonly MergeConflict[]
  readonly settled: readonly MergeConflict[]
  change(next: MergeDocument): void
  resolve(key: string, choice: MergeResolution): readonly MergeConflict[]
  save(): Promise<MergeSaveResult>
  dispose(): void
}

/**
 * Opens a document session whose every outside write goes through `mergeDocuments`, and hands back
 * the editor's view of it. A conflict is carried out of `merge` as a throw, which is the one signal
 * Orca's session treats as "keep the draft and write nothing" — the merged document it would
 * otherwise save is never built.
 */
export async function createMergeHandler(host: MergeHost): Promise<MergeHandler> {
  const documents = host.document
  if (documents === undefined) {
    throw new TypeError('this frame has no document session: a merge needs a custom editor frame')
  }

  let sides: Sides | null = null
  let resolutions: Record<string, MergeResolution> = {}
  let report: MergeReport | null = null

  const session = await documents.session<MergeDocument>({
    decode: decodeDocument,
    encode: encodeDocument,
    merge: (base, outside, mine) => {
      sides = { base, outside, mine }
      report = mergeDocuments(base, outside, mine, { resolutions })
      if (report.conflicts.length > 0) throw new MergeConflictError(report.conflicts)
      return report.document
    }
  })

  return {
    get document() {
      return report?.document ?? session.value
    },
    get conflicts() {
      return report?.conflicts ?? []
    },
    get settled() {
      return report?.settled ?? []
    },
    change(next) {
      if (report !== null && report.conflicts.length > 0 && sides !== null) {
        // A conflict stands, so the decision is a resolution, not a write. The edit still counts:
        // it is merged against the same two other sides, and the conflict list stays true.
        sides = { ...sides, mine: next }
        report = mergeDocuments(sides.base, sides.outside, next, { resolutions })
        return
      }
      report = null
      session.change(next)
    },
    resolve(key, choice) {
      if (sides === null) {
        throw new Error('no merge is pending: only a conflict this handler found can be resolved')
      }
      resolutions = { ...resolutions, [key]: choice }
      report = mergeDocuments(sides.base, sides.outside, sides.mine, { resolutions })
      return report.conflicts
    },
    async save() {
      const pending = report?.conflicts ?? []
      if (pending.length > 0) return { status: 'conflicted', conflicts: pending }
      // A conflict a person settled is pushed only now, so an unresolved one never reaches a save.
      if (report !== null && report.settled.length > 0) session.change(report.document)
      try {
        await session.flush()
      } catch (error) {
        const found = report?.conflicts ?? []
        if (found.length > 0) return { status: 'conflicted', conflicts: found }
        throw error
      }
      sides = null
      report = null
      resolutions = {}
      return { status: 'applied' }
    },
    dispose() {
      session.dispose()
    }
  }
}

// --- what the merge reads and writes ------------------------------------------------------------

type Collector = { conflicts: MergeConflict[]; settled: MergeConflict[] }
/** The three documents a merge reads, always in the spec's order: base, outside, mine. */
type Sides = { base: MergeDocument; outside: MergeDocument; mine: MergeDocument }
/** The three rows one id may have, in the same order; `undefined` means that side has no such row. */
type RowSides = { base: MergeRow | undefined; outside: MergeRow | undefined; mine: MergeRow | undefined }
/** A row both sides still have, so its fields are what the merge is about. */
type SharedRow = { base: MergeRow | undefined; outside: MergeRow; mine: MergeRow }
/** What the merge collects and what a person already decided: the report in progress. */
type MergeContext = {
  resolutions: Readonly<Record<string, MergeResolution>> | undefined
  collector: Collector
}

/** Code-unit order, so an id sorts the same on every machine (Spec §4.8.4: 按 id 排序稳定化). */
function compareIds(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

function unionKeys(...documents: JsonObject[]): string[] {
  const keys = new Set<string>()
  for (const document of documents) for (const key of Object.keys(document)) keys.add(key)
  return [...keys].sort(compareIds)
}

function isObject(value: JsonValue | undefined): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * A conflict is settled or it is not: a supplied resolution takes the field, and anything left over is
 * a conflict a person still has to answer. Every conflict the merge raises goes through here, so the
 * two lists the editor reads can never disagree about what is still open.
 */
function settle(conflict: MergeConflict, context: MergeContext): MergeResolution | undefined {
  const resolution = context.resolutions?.[mergeConflictKey(conflict)]
  if (resolution === undefined) {
    context.collector.conflicts.push(conflict)
    return undefined
  }
  context.collector.settled.push({ ...conflict, resolution })
  return resolution
}

/** JSON equality: arrays by position, objects by field, so a key's order never makes a change. */
function same(left: JsonValue | undefined, right: JsonValue | undefined): boolean {
  if (left === right) return true
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false
    return left.every((value, index) => same(value, right[index]))
  }
  if (!isObject(left) || !isObject(right)) return false
  const keys = Object.keys(left)
  if (keys.length !== Object.keys(right).length) return false
  return keys.every((key) => Object.hasOwn(right, key) && same(left[key], right[key]))
}

function numberOf(value: JsonValue | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

/** The rows of one table, addressed by `id`: a row without a string id has no place in the merge. */
function rowsById(document: MergeDocument, table: MergeTable): Map<string, MergeRow> {
  const rows = new Map<string, MergeRow>()
  const listed = document[table]
  if (!Array.isArray(listed)) return rows
  for (const row of listed) {
    if (isObject(row) && typeof row.id === 'string') rows.set(row.id, row as MergeRow)
  }
  return rows
}

/**
 * A row with its `id` first and its other fields sorted: the same merge always renders the same
 * bytes, so a save leaves a diff a person can read.
 */
function withId(id: string, fields: JsonObject): MergeRow {
  const row: MergeRow = { id }
  for (const key of Object.keys(fields).sort(compareIds)) {
    const value = fields[key]
    if (key !== 'id' && value !== undefined) row[key] = value
  }
  return row
}

function mergeTable(table: MergeTable, sides: Sides, context: MergeContext): MergeRow[] {
  const before = rowsById(sides.base, table)
  const theirs = rowsById(sides.outside, table)
  const ours = rowsById(sides.mine, table)
  // The union, not whichever table happens to be longest: an id one side added is kept, and an id
  // one side removed still has a row here (a Note keeps its number as a tombstone, Spec §4.8.3).
  const ids = [...new Set([...before.keys(), ...theirs.keys(), ...ours.keys()])].sort(compareIds)
  const rows: MergeRow[] = []
  for (const id of ids) {
    const row = mergeRow(table, id, { base: before.get(id), outside: theirs.get(id), mine: ours.get(id) }, context)
    if (row !== null) rows.push(row)
  }
  return rows
}

/** `deleted` is the Note table's tombstone bit (Spec §4.8.3); a Shot row has none, it simply goes. */
function tombstone(table: MergeTable, row: MergeRow | undefined): MergeRow | null {
  if (table === 'shots' || row === undefined) return null
  return withId(row.id, { ...row, deleted: true })
}

function mergeRow(table: MergeTable, id: string, sides: RowSides, context: MergeContext): MergeRow | null {
  const { base, outside, mine } = sides
  if (outside !== undefined && mine !== undefined) return mergeFields(table, id, { base, outside, mine }, context)

  // A row on one side only. When the base had it too, the other side removed it.
  if (outside === undefined && mine === undefined) return tombstone(table, base)
  const removedOutside = outside === undefined
  const kept = (removedOutside ? mine : outside) as MergeRow
  if (base === undefined) return withId(id, kept)

  // Uncontested while the side that still has the row left it exactly as it was: the removal wins.
  if (same(kept, base)) return tombstone(table, kept)

  // A removal on one side against a change on the other is a decision, so it is recorded rather than
  // taken either way. The row stays in view, and no save happens until a person resolves it.
  const conflict: MergeConflict = {
    table,
    id,
    field: 'deleted',
    base: false,
    outside: removedOutside,
    mine: !removedOutside
  }
  const resolution = settle(conflict, context)
  if (resolution === undefined) return withId(id, kept)
  const removalStands = resolution === (removedOutside ? 'outside' : 'mine')
  return removalStands ? tombstone(table, kept) : withId(id, kept)
}

function mergeFields(table: MergeTable, id: string, sides: SharedRow, context: MergeContext): MergeRow {
  const fields: JsonObject = {}
  for (const key of unionKeys(sides.base ?? {}, sides.outside, sides.mine)) {
    if (key === 'id') continue
    const before = sides.base?.[key]
    const theirs = sides.outside[key]
    const ours = sides.mine[key]
    let taken: JsonValue | undefined
    if (same(ours, before)) taken = theirs
    else if (same(theirs, before)) taken = ours
    else if (same(theirs, ours)) taken = ours
    else {
      // Both sides moved this field to different values: record it and keep the tab's, never pick.
      const conflict: MergeConflict = { table, id, field: key, base: before, outside: theirs, mine: ours }
      const resolution = settle(conflict, context)
      taken = resolution === 'outside' ? theirs : ours
    }
    if (taken !== undefined) fields[key] = taken
  }
  return withId(id, fields)
}

/** The document is JSON text; bytes are not a document this merge can align. */
function decodeDocument(content: EditorContent): MergeDocument {
  if (content.kind !== 'text') throw new TypeError('a mergeable document is JSON text, not bytes')
  const parsed: unknown = JSON.parse(content.text)
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new TypeError('a mergeable document holds a JSON object')
  }
  return parsed as MergeDocument
}

/** Two spaces and a trailing newline: the form every other write in this plugin produces. */
function encodeDocument(document: MergeDocument): EditorContent {
  return { kind: 'text', text: `${JSON.stringify(document, null, 2)}\n` }
}
