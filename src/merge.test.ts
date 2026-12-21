// T7 at the merge seam (Spec §4.8.4, §5 T7): the three-way merge is the one thing that keeps an
// outside write from eating a draft. An Orca custom editor frame gets no file path and no file
// system, so `orca.document.session()` hands it `merge(base, outside, mine)` and nothing else
// (ADR-0008).
//
// Four cases drive that real frame session through `mockEditorHost`, which is where a save, a refusal
// and a write are observable. The rest drive the two pure calls the session hands its three values
// to — `mergeDocuments` for the conflict list, `merge` for the document alone — because the host's
// stand-in lands a disk rewrite under a draft as a refused edit rather than as an `ancestor`
// document. The two merge bases the spec names are covered exactly: the last accepted value when an
// edit waits, and the text the edits started from when the disk is rewritten under them.
//
// Nothing here asserts how the merge is written: a Shot row is only ever found by `shot.id` and a
// Note row by `note.id`, so a rewrite behind this seam must not break a case.
import { assert, mockEditorHost, test, type MockEditorEdit, type MockEditorHost } from 'orca/testing'
import {
  createMergeHandler,
  merge,
  mergeConflictKey,
  mergeDocuments,
  type MergeConflict,
  type MergeDocument,
  type MergeHandler,
  type MergeRow,
  type MergeTable
} from './merge'

/**
 * A `review/state.json` as the Review Desk writes it (Spec §4.8.3): the two keyed tables plus the
 * scalars around them. The Shot and Note ids are the fixture's spine — every case that adds or
 * removes a row says which id moved, never which index.
 */
const STATE: MergeDocument = {
  schemaVersion: 1,
  version: 3,
  updatedAt: '2026-01-01T00:00:00.000Z',
  fps: 30,
  shots: [
    { id: 'S01', k0: 0, k1: 90, vo: '开场', status: 'none' },
    { id: 'S02', k0: 90, k1: 180, vo: '特写', status: 'none' }
  ],
  notes: [
    { id: 'N001', shot: 'S01', time: 0.5, text: '开场太慢', status: '待改' },
    { id: 'N002', shot: 'S01', time: 1.5, text: '字幕错位', status: '待改' },
    { id: 'N003', shot: 'S02', time: 3.5, text: '手抖', status: '待改' }
  ],
  nextNote: 4
}

function clone<T>(value: T): T {
  return structuredClone(value)
}

/** The file as Orca holds it: a JSON text, which is what a save writes. */
function text(document: MergeDocument): string {
  return JSON.stringify(document)
}

function parseText(value: string | undefined): MergeDocument {
  if (typeof value !== 'string') assert.fail('the file should hold text')
  return JSON.parse(value) as MergeDocument
}

/** What locates a conflict: the table it sits in, the row's id, and the field both sides changed. */
function keyed(conflicts: readonly MergeConflict[]): string[][] {
  return conflicts.map((conflict) => [conflict.table, conflict.id, conflict.field])
}

/** A table read as rows; the merge only ever sees rows that the fixture put there. */
function rowsOf(document: MergeDocument, table: MergeTable): MergeRow[] {
  const rows = document[table]
  assert.ok(Array.isArray(rows), `${table} should be a table`)
  return rows as MergeRow[]
}

function idsOf(document: MergeDocument, table: MergeTable): string[] {
  return rowsOf(document, table).map((row) => row.id)
}

function rowOf(document: MergeDocument, table: MergeTable, id: string): MergeRow {
  const row = rowsOf(document, table).find((entry) => entry.id === id)
  assert.ok(row, `${table} should hold ${id}`)
  return row
}

/** Every edit Orca accepted; a refused one is an attempt, not a write. */
function applied(host: MockEditorHost): readonly MockEditorEdit[] {
  return host.edits.filter((edit) => edit.refused === undefined)
}

/** One frame session and its merge handler, both gone when the case ends. */
async function withHandler(run: (host: MockEditorHost, handler: MergeHandler) => Promise<void>): Promise<void> {
  const host = mockEditorHost({ text: text(STATE) })
  const handler = await createMergeHandler(host.orca)
  try {
    await run(host, handler)
  } finally {
    handler.dispose()
    host.dispose()
  }
}

/** A save Orca refused because two sides changed the same field of the same row. */
async function conflictingSave(
  host: MockEditorHost,
  handler: MergeHandler,
  table: MergeTable,
  id: string,
  field: string
): Promise<void> {
  const mine = clone(STATE)
  rowOf(mine, table, id)[field] = 'mine'
  handler.change(mine)
  const outside = clone(STATE)
  rowOf(outside, table, id)[field] = 'outside'
  host.conflictNext(text(outside))
  const saved = await handler.save()
  assert.equal(saved.status, 'conflicted')
}

test('an outside write that lands while an edit waits merges by id, and the save writes the union', async () => {
  await withHandler(async (host, handler) => {
    // The tab edits S01's status and N003's status; the disk edited S02 and appended N004.
    const mine = clone(STATE)
    rowOf(mine, 'shots', 'S01').status = '通过'
    rowOf(mine, 'notes', 'N003').status = '改中'
    handler.change(mine)

    const outside = clone(STATE)
    rowOf(outside, 'shots', 'S02').status = '通过'
    rowsOf(outside, 'notes').push({ id: 'N004', shot: 'S02', time: 4.5, text: '转场生硬', status: '待改' })
    outside.nextNote = 5
    host.replace(text(outside))

    assert.deepEqual(await handler.save(), { status: 'applied' })

    const written = parseText(host.text)
    assert.deepEqual(idsOf(written, 'shots'), ['S01', 'S02'])
    assert.equal(rowOf(written, 'shots', 'S01').status, '通过')
    assert.equal(rowOf(written, 'shots', 'S02').status, '通过')
    assert.deepEqual(idsOf(written, 'notes'), ['N001', 'N002', 'N003', 'N004'])
    assert.equal(rowOf(written, 'notes', 'N003').status, '改中')
    // Nobody had a conflict here, so the merge is not a reason to leave the counter behind.
    assert.equal(written.nextNote, 5)
    assert.deepEqual(handler.conflicts, [])
    assert.equal(applied(host).length, 1)
  })
})

test('a disk rewrite under unsaved edits merges against the text those edits started from', () => {
  // The tab opened on `start`; the disk was rewritten under it: S01 re-recorded and S03 appended.
  const start = clone(STATE)
  const outside = clone(STATE)
  rowOf(outside, 'shots', 'S01').vo = '开场（重录）'
  rowsOf(outside, 'shots').push({ id: 'S03', k0: 180, k1: 240, vo: '收尾', status: 'none' })
  // The tab's own unsaved edit is S02's vo, a different row from the disk's rewrite.
  const mine = clone(STATE)
  rowOf(mine, 'shots', 'S02').vo = '特写（改）'

  const report = mergeDocuments(start, outside, mine)

  assert.deepEqual(report.conflicts, [])
  assert.deepEqual(
    rowsOf(report.document, 'shots').map((shot) => [shot.id, shot.vo]),
    [
      ['S01', '开场（重录）'],
      ['S02', '特写（改）'],
      ['S03', '收尾']
    ]
  )
})

test('a disk rewrite that hits the field being edited is a conflict, not an overwrite of the draft', async () => {
  await withHandler(async (host, handler) => {
    const mine = clone(STATE)
    rowOf(mine, 'shots', 'S01').vo = '我的开场'
    handler.change(mine)
    // The disk rewrites the very field the tab is editing, before anything was accepted.
    const outside = clone(STATE)
    rowOf(outside, 'shots', 'S01').vo = '磁盘的开场'
    host.replace(text(outside))

    const saved = await handler.save()

    assert.equal(saved.status, 'conflicted')
    assert.deepEqual(keyed(handler.conflicts), [['shots', 'S01', 'vo']])
    // The draft stays in the tab; the disk keeps what the outside write put there; nothing was written.
    assert.equal(rowOf(handler.document, 'shots', 'S01').vo, '我的开场')
    assert.equal(rowOf(parseText(host.text), 'shots', 'S01').vo, '磁盘的开场')
    assert.deepEqual(applied(host), [])
  })
})

test('a Shot field both sides changed is a conflict, and a save with a conflict never reaches applyEdit', async () => {
  await withHandler(async (host, handler) => {
    await conflictingSave(host, handler, 'shots', 'S01', 'vo')

    assert.equal(handler.conflicts.length, 1)
    const [conflict] = handler.conflicts
    assert.deepEqual(
      { table: conflict.table, id: conflict.id, field: conflict.field },
      { table: 'shots', id: 'S01', field: 'vo' }
    )
    // The three values the editor shows side by side, and the side the merge kept in between.
    assert.equal(conflict.base, '开场')
    assert.equal(conflict.outside, 'outside')
    assert.equal(conflict.mine, 'mine')
    assert.equal(rowOf(handler.document, 'shots', 'S01').vo, 'mine')
    assert.equal(rowOf(parseText(host.text), 'shots', 'S01').vo, 'outside')

    // A second save while the conflict stands writes nothing and does not even try.
    const attempts = host.edits.length
    assert.equal((await handler.save()).status, 'conflicted')
    assert.equal(host.edits.length, attempts)
    assert.deepEqual(applied(host), [])

    // The per-conflict entry a person resolves: taking the outside value lets the save through.
    for (const entry of handler.conflicts) handler.resolve(mergeConflictKey(entry), 'outside')
    assert.deepEqual(handler.conflicts, [])
    assert.equal(handler.settled.length, 1)
    assert.equal(handler.settled[0].resolution, 'outside')
    assert.deepEqual(await handler.save(), { status: 'applied' })
    assert.equal(rowOf(parseText(host.text), 'shots', 'S01').vo, 'outside')
  })
})

test('a Note field both sides changed is a conflict on that Note id, not on a neighbour', async () => {
  await withHandler(async (host, handler) => {
    await conflictingSave(host, handler, 'notes', 'N002', 'text')

    assert.deepEqual(keyed(handler.conflicts), [['notes', 'N002', 'text']])
    // N001 and N003 are untouched, so a conflict on N002 must not move either of them.
    const written = parseText(host.text)
    assert.equal(rowOf(written, 'notes', 'N001').text, '开场太慢')
    assert.equal(rowOf(written, 'notes', 'N003').text, '手抖')
    assert.deepEqual(applied(host), [])
  })
})

test('a deleted Note keeps its number: the row stays as a tombstone and nothing is renumbered', () => {
  // The Review Desk deleted N002 on the disk; the tab changed nothing, so the delete is not contested.
  const base = clone(STATE)
  const outside = clone(STATE)
  outside.notes = rowsOf(outside, 'notes').filter((note) => note.id !== 'N002')
  rowsOf(outside, 'notes').push({ id: 'N004', shot: 'S02', time: 4.5, text: '转场生硬', status: '待改' })
  outside.nextNote = 5
  const mine = clone(STATE)

  const report = mergeDocuments(base, outside, mine)

  // The id order is the numbers' order: N002 still sits between N001 and N003, marked, not reused.
  assert.deepEqual(idsOf(report.document, 'notes'), ['N001', 'N002', 'N003', 'N004'])
  assert.equal(rowOf(report.document, 'notes', 'N002').deleted, true)
  assert.equal(rowOf(report.document, 'notes', 'N001').deleted, undefined)
  assert.equal(rowOf(report.document, 'notes', 'N003').deleted, undefined)
  // The highest number is still N004, so the desk's next Note is N005: N002 is never handed out again.
  const highest = Math.max(...idsOf(report.document, 'notes').map((id) => Number(id.slice(1))))
  assert.equal(highest + 1, 5)
  assert.equal(report.document.nextNote, 5)
})

test('a row inserted in the middle of a table never moves an edit onto its neighbour', () => {
  // Every id here moves by one position once the outside write lands; an index-wise merge would put
  // mine's edits on the rows that took their places.
  const base = clone(STATE)
  const outside = clone(STATE)
  rowsOf(outside, 'shots').splice(1, 0, { id: 'S01A', k0: 45, k1: 60, vo: '插入', status: 'none' })
  rowsOf(outside, 'notes').splice(1, 0, { id: 'N001A', shot: 'S01', time: 1, text: '插入', status: '待改' })
  const mine = clone(STATE)
  rowOf(mine, 'shots', 'S02').vo = '我改的 S02'
  rowOf(mine, 'notes', 'N002').text = '我改的 N002'

  const merged = merge(base, outside, mine)

  assert.deepEqual(idsOf(merged, 'shots'), ['S01', 'S01A', 'S02'])
  assert.equal(rowOf(merged, 'shots', 'S02').vo, '我改的 S02')
  assert.equal(rowOf(merged, 'shots', 'S01A').vo, '插入')
  assert.deepEqual(idsOf(merged, 'notes'), ['N001', 'N001A', 'N002', 'N003'])
  assert.equal(rowOf(merged, 'notes', 'N002').text, '我改的 N002')
  assert.equal(rowOf(merged, 'notes', 'N001A').text, '插入')
})

test('schemaVersion takes the higher side, and an outside bump keeps the edits the tab made', () => {
  const base = clone(STATE)
  const outside = clone(STATE)
  outside.schemaVersion = 2
  // The newer structure: a Shot gains a version list, and the file gains a top-level table.
  rowOf(outside, 'shots', 'S01').versions = [{ v: 1, file: 'clips/S01/v1.mp4' }]
  outside.renders = []
  outside.updatedAt = '2026-02-02T00:00:00.000Z'
  // The tab edited S01's vo and the top-level version number.
  const mine = clone(STATE)
  rowOf(mine, 'shots', 'S01').vo = '我改的开场'
  mine.version = 4

  const report = mergeDocuments(base, outside, mine)

  assert.deepEqual(report.conflicts, [])
  assert.equal(report.document.schemaVersion, 2)
  // The tab's edit survives the bump, and the field the newer structure added is aligned in.
  assert.equal(rowOf(report.document, 'shots', 'S01').vo, '我改的开场')
  assert.deepEqual(rowOf(report.document, 'shots', 'S01').versions, [{ v: 1, file: 'clips/S01/v1.mp4' }])
  // A top-level scalar both sides changed keeps the tab's value; one only the disk changed lands.
  assert.equal(report.document.version, 4)
  assert.equal(report.document.updatedAt, '2026-02-02T00:00:00.000Z')
  assert.deepEqual(report.document.renders, [])
})

test('top-level scalars keep mine when both sides changed them, and take the side that changed', () => {
  const base = clone(STATE)
  const outside = clone(STATE)
  const mine = clone(STATE)
  outside.version = 5
  mine.version = 4
  outside.updatedAt = '2026-02-02T00:00:00.000Z'

  const report = mergeDocuments(base, outside, mine)

  assert.equal(report.document.version, 4)
  assert.equal(report.document.updatedAt, '2026-02-02T00:00:00.000Z')
})

test('both tables come out sorted by id, whatever order the sides wrote them in', () => {
  const base: MergeDocument = {
    schemaVersion: 1,
    shots: [
      { id: 'S10', vo: 'ten' },
      { id: 'S2', vo: 'two' }
    ],
    notes: [
      { id: 'N010', text: 'ten' },
      { id: 'N002', text: 'two' }
    ]
  }
  const outside = clone(base)
  // The tab left the content alone but wrote both tables in the other order: not a change.
  const mine: MergeDocument = {
    schemaVersion: 1,
    shots: rowsOf(base, 'shots').slice().reverse(),
    notes: rowsOf(base, 'notes').slice().reverse()
  }

  const report = mergeDocuments(base, outside, mine)

  assert.deepEqual(report.conflicts, [])
  // Code-unit order, so `S10` sorts before `S2` and no locale decides it.
  assert.deepEqual(idsOf(report.document, 'shots'), ['S10', 'S2'])
  assert.deepEqual(idsOf(report.document, 'notes'), ['N002', 'N010'])
})
