/* global orca */
// Native Review Desk custom editor (Spec §4.9.1, M2-2, ADR-0007, ADR-0008).
// Classic script: no import or export, no absolute paths, no localhost URLs. Media arrives from the
// worker in independently padded base64 chunks decoded one chunk at a time, and any unresolved
// merge conflict throws out of `session.merge` so Orca writes nothing until a person resolves it.
//
// The layout answers one question at a time: 左边是镜头，右边是选中镜头的画面和它的批注。What a
// person reads changed with the rest of the console — a 通过率 and four counts instead of
// `3 shots · 4 notes · nextNote 5`, a Chinese badge instead of a raw `status` field, and a deleted
// note that is a record: folded away under 已删除 (N), greyed, struck through, and with no button.

// ── the page ─────────────────────────────────────────────────────────────────────────────────
const editorPhase = document.getElementById('editor-phase')
const conflictsSection = document.getElementById('conflicts')
const conflictCount = document.getElementById('conflict-count')
const conflictList = document.getElementById('conflict-list')
const edRate = document.getElementById('ed-rate')
const edCountPending = document.getElementById('ed-count-pending')
const edCountFixing = document.getElementById('ed-count-fixing')
const edCountRejected = document.getElementById('ed-count-rejected')
const edCountPassed = document.getElementById('ed-count-passed')
const edShotsCount = document.getElementById('ed-shots-count')
const edNotesCount = document.getElementById('ed-notes-count')
const shotsList = document.getElementById('shots')
const notesList = document.getElementById('notes')
const deletedSection = document.getElementById('deleted-section')
const deletedSummary = document.getElementById('deleted-summary')
const deletedList = document.getElementById('deleted-list')
const previewMedia = document.getElementById('preview-media')
const previewCaption = document.getElementById('preview-caption')
const filterAll = document.getElementById('ed-filter-all')
const filterPending = document.getElementById('ed-filter-pending')
const filterFixing = document.getElementById('ed-filter-fixing')
const filterRejected = document.getElementById('ed-filter-rejected')
const filterPassed = document.getElementById('ed-filter-passed')
const noteShotSelect = document.getElementById('note-shot')
const noteTextInput = document.getElementById('note-text')
const noteAddButton = document.getElementById('note-add')
const rerenderNeighbors = document.getElementById('rerender-neighbors')
const rerenderPlanButton = document.getElementById('rerender-plan')
const rerenderList = document.getElementById('rerender-list')
const rerenderNote = document.getElementById('rerender-note')
const diskReading = document.getElementById('disk-reading')
const editorNote = document.getElementById('editor-note')


// --- pure three-way merge aligned with src/merge.ts --------------------------------------------

function compareIds(left, right) {
  return left < right ? -1 : left > right ? 1 : 0
}

function isObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function unionKeys() {
  const keys = new Set()
  for (let i = 0; i < arguments.length; i += 1) {
    const doc = arguments[i]
    if (!isObject(doc)) continue
    for (const key of Object.keys(doc)) keys.add(key)
  }
  return Array.from(keys).sort(compareIds)
}

function mergeConflictKey(conflict) {
  return conflict.table + '/' + conflict.id + '/' + conflict.field
}

function same(left, right) {
  if (left === right) return true
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false
    return left.every((value, index) => same(value, right[index]))
  }
  if (!isObject(left) || !isObject(right)) return false
  const keys = Object.keys(left)
  if (keys.length !== Object.keys(right).length) return false
  return keys.every((key) => Object.prototype.hasOwnProperty.call(right, key) && same(left[key], right[key]))
}

function numberOf(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

function settleConflict(conflict, context) {
  const key = mergeConflictKey(conflict)
  const resolution = context.resolutions ? context.resolutions[key] : undefined
  if (resolution === undefined) {
    context.collector.conflicts.push(conflict)
    return undefined
  }
  context.collector.settled.push({
    table: conflict.table,
    id: conflict.id,
    field: conflict.field,
    base: conflict.base,
    outside: conflict.outside,
    mine: conflict.mine,
    resolution
  })
  return resolution
}

function rowsById(doc, table) {
  const rows = new Map()
  const listed = isObject(doc) ? doc[table] : undefined
  if (!Array.isArray(listed)) return rows
  for (const row of listed) {
    if (isObject(row) && typeof row.id === 'string') rows.set(row.id, row)
  }
  return rows
}

function withId(id, fields) {
  const row = { id }
  const keys = Object.keys(fields).sort(compareIds)
  for (const key of keys) {
    const value = fields[key]
    if (key !== 'id' && value !== undefined) row[key] = value
  }
  return row
}

function tombstone(table, row) {
  if (table === 'shots' || row === undefined) return null
  return withId(row.id, Object.assign({}, row, { deleted: true }))
}

function mergeFields(table, id, sides, context) {
  const fields = {}
  const keys = unionKeys(sides.base || {}, sides.outside, sides.mine)
  for (const key of keys) {
    if (key === 'id') continue
    const before = sides.base ? sides.base[key] : undefined
    const theirs = sides.outside[key]
    const ours = sides.mine[key]
    let taken
    if (same(ours, before)) taken = theirs
    else if (same(theirs, before)) taken = ours
    else if (same(theirs, ours)) taken = ours
    else {
      const conflict = { table, id, field: key, base: before, outside: theirs, mine: ours }
      const resolution = settleConflict(conflict, context)
      taken = resolution === 'outside' ? theirs : ours
    }
    if (taken !== undefined) fields[key] = taken
  }
  return withId(id, fields)
}

function mergeRow(table, id, sides, context) {
  const before = sides.base
  const theirs = sides.outside
  const ours = sides.mine
  if (theirs !== undefined && ours !== undefined) {
    return mergeFields(table, id, { base: before, outside: theirs, mine: ours }, context)
  }
  if (theirs === undefined && ours === undefined) return tombstone(table, before)
  const removedOutside = theirs === undefined
  const kept = removedOutside ? ours : theirs
  if (before === undefined) return withId(id, kept)
  if (same(kept, before)) return tombstone(table, kept)
  const conflict = {
    table,
    id,
    field: 'deleted',
    base: false,
    outside: removedOutside,
    mine: !removedOutside
  }
  const resolution = settleConflict(conflict, context)
  if (resolution === undefined) return withId(id, kept)
  const removalStands = resolution === (removedOutside ? 'outside' : 'mine')
  return removalStands ? tombstone(table, kept) : withId(id, kept)
}

function mergeTable(table, sides, context) {
  const before = rowsById(sides.base, table)
  const theirs = rowsById(sides.outside, table)
  const ours = rowsById(sides.mine, table)
  const idSet = new Set()
  for (const id of before.keys()) idSet.add(id)
  for (const id of theirs.keys()) idSet.add(id)
  for (const id of ours.keys()) idSet.add(id)
  const ids = Array.from(idSet).sort(compareIds)
  const rows = []
  for (const id of ids) {
    const row = mergeRow(
      table,
      id,
      { base: before.get(id), outside: theirs.get(id), mine: ours.get(id) },
      context
    )
    if (row !== null) rows.push(row)
  }
  return rows
}

function mergeReview(base, outside, mine, resolutions) {
  const collector = { conflicts: [], settled: [] }
  const sides = { base, outside, mine }
  const context = { resolutions: resolutions || {}, collector }
  const merged = {}
  const keys = unionKeys(base, outside, mine)
  for (const key of keys) {
    if (key === 'shots' || key === 'notes') {
      merged[key] = mergeTable(key, sides, context)
      continue
    }
    if (key === 'schemaVersion') {
      const version = Math.max(numberOf(base[key]), numberOf(outside[key]), numberOf(mine[key]))
      if (version > 0) merged[key] = version
      continue
    }
    const before = base[key]
    const taken = same(mine[key], before) ? outside[key] : mine[key]
    if (taken !== undefined) merged[key] = taken
  }
  return { document: merged, conflicts: collector.conflicts, settled: collector.settled }
}

class MergeConflictError extends Error {
  constructor(conflicts) {
    super('merge refused: ' + conflicts.length + ' conflict(s) remain unresolved')
    this.name = 'MergeConflictError'
    this.code = 'merge-conflict'
    this.conflicts = conflicts
  }
}

if (typeof globalThis !== 'undefined') {
  globalThis.__reviewMerge = mergeReview
  globalThis.__reviewMergeConflictKey = mergeConflictKey
}


// --- state -------------------------------------------------------------------------------------

let session = null
let value = null
let conflicts = []
let settled = []
let resolutions = {}
let mergeSides = null
let lastRerender = null
let autoNoteMediaRequested = false
let diskPictureRequested = false
/** The Shot whose frame the right-hand column shows, and what it last loaded. */
let selectedShot = ''
let previewLoadedKey = ''
/** Which state the pills are narrowing to; 全部 is the default and the only one that shows 已删除. */
let filter = '全部'
const noteMediaCache = new Map()
const objectUrls = []

// --- the words ---------------------------------------------------------------------------------

/** The tone each Note state's badge wears. */
const NOTE_TONE = { 待改: 'warn', 改中: 'run', 驳回: 'danger', 已通过: 'ok' }
/** The pills, in page order, each with the value it narrows to. */
const FILTERS = [
  { button: filterAll, value: '全部' },
  { button: filterPending, value: '待改' },
  { button: filterFixing, value: '改中' },
  { button: filterRejected, value: '驳回' },
  { button: filterPassed, value: '已通过' }
]

// --- small helpers ----------------------------------------------------------------------------

function cloneDoc(doc) {
  return JSON.parse(JSON.stringify(doc))
}

function setError(message) {
  // The footer is one dot and one line. With nothing to report it says 就绪, because a dot beside
  // an empty slot reads as a panel that failed to draw its own status.
  editorNote.textContent = message || '就绪'
}

function reviewFolder() {
  if (!value || typeof value.review !== 'string' || value.review.trim() === '') return null
  return value.review
}

function shotsOf(doc) {
  return doc && Array.isArray(doc.shots) ? doc.shots : []
}

function notesOf(doc) {
  return doc && Array.isArray(doc.notes) ? doc.notes : []
}

function fpsOf(doc) {
  return doc && typeof doc.fps === 'number' && Number.isFinite(doc.fps) && doc.fps > 0 ? doc.fps : 30
}

/** `mm:ss`, the way a cutting room says a position, and `tabular-nums` keeps it from jittering. */
function formatTimecode(frame, fps) {
  if (typeof frame !== 'number' || !Number.isFinite(frame)) return '??:??'
  const seconds = Math.max(0, Math.round(frame / fps))
  const mm = String(Math.floor(seconds / 60)).padStart(2, '0')
  const ss = String(seconds % 60).padStart(2, '0')
  return mm + ':' + ss
}

function valueLabel(item) {
  if (item === undefined) return '（这一份没有）'
  if (typeof item === 'string') return item
  return JSON.stringify(item)
}

function nextNoteNumber(doc) {
  if (doc && typeof doc.nextNote === 'number' && Number.isInteger(doc.nextNote) && doc.nextNote > 0) {
    return doc.nextNote
  }
  let highest = 0
  for (const row of notesOf(doc)) {
    if (!row || typeof row.id !== 'string') continue
    const match = /^N(\d+)$/.exec(row.id)
    if (match) highest = Math.max(highest, Number(match[1]))
  }
  return highest + 1
}

function formatNoteId(num) {
  return 'N' + String(num).padStart(3, '0')
}

/** One element with its class and its text: the three things a row on this page ever needs. */
function node(tag, className, text) {
  const element = document.createElement(tag)
  if (className) element.className = className
  if (text !== undefined) element.textContent = String(text)
  return element
}

/** A state badge. The tone is the page's, the word is the Note's own. */
function badge(tone, text) {
  return node('span', 'badge badge-' + tone, text)
}

/** A Note's state, read from whatever the document calls it. Anything unrecognised is 待改. */
function noteState(note) {
  const raw = note && typeof note.status === 'string' ? note.status.trim() : ''
  if (raw === '驳回' || raw === 'rejected') return '驳回'
  if (raw === '改中' || raw === 'fixing' || raw === 'claimed') return '改中'
  if (raw === '已通过' || raw === '通过' || raw === 'passed' || raw === 'done') return '已通过'
  return '待改'
}

/**
 * A Shot's state, decided by the Notes still open on it: 驳回 outranks 待改, which outranks 改中.
 * A Shot nobody has anything to change is 已通过 — that is what "no open note" means to a person.
 */
function shotState(shot, notes) {
  const mine = notes.filter((row) => row && row.shot === shot.id && row.deleted !== true)
  const states = mine.map(noteState)
  if (states.includes('驳回')) return '驳回'
  if (states.includes('待改')) return '待改'
  if (states.includes('改中')) return '改中'
  return '已通过'
}

/** The summary: how many Shots there are, how many passed, and the four counts behind it. */
function tally(doc) {
  const shots = shotsOf(doc)
  const notes = notesOf(doc)
  const counts = { 待改: 0, 改中: 0, 驳回: 0, 已通过: 0 }
  for (const shot of shots) counts[shotState(shot, notes)] += 1
  const total = shots.length
  const rate = total === 0 ? null : Math.round((counts['已通过'] / total) * 100)
  return { counts, total, rate }
}

/** A grey plate where a frame would go: never a bright placeholder pretending to be a picture. */
function statePlate(text) {
  return node('div', 'preview-state', text)
}

// --- document mutations ------------------------------------------------------------------------

function commitDocument(next) {
  value = next
  if (conflicts.length > 0 && mergeSides !== null) {
    mergeSides = { base: mergeSides.base, outside: mergeSides.outside, mine: next }
    const report = mergeReview(mergeSides.base, mergeSides.outside, mergeSides.mine, resolutions)
    conflicts = report.conflicts
    settled = report.settled
    value = report.document
    render()
    return
  }
  if (session && !session.readOnly) {
    session.change(next)
  }
  render()
}

function resolveConflict(key, choice) {
  if (mergeSides === null) return
  resolutions = Object.assign({}, resolutions, { [key]: choice })
  const report = mergeReview(mergeSides.base, mergeSides.outside, mergeSides.mine, resolutions)
  conflicts = report.conflicts
  settled = report.settled
  value = report.document
  render()
  if (conflicts.length === 0 && session && !session.readOnly) {
    mergeSides = null
    resolutions = {}
    session.change(report.document)
    if (typeof session.flush === 'function') {
      session.flush().catch((error) => {
        setError('存不下这次合并 · ' + (error && error.code ? error.code : 'error'))
      })
    }
    setError('冲突都按你的选择解决了，已保存。')
  }
}

function addNote() {
  if (!value) return
  const text = (noteTextInput.value || '').trim()
  if (text === '') {
    setError('先写一句要改什么。')
    return
  }
  const shots = shotsOf(value)
  const chosenShot = noteShotSelect.value || (shots[0] && shots[0].id) || ''
  if (chosenShot === '') {
    setError('先选一个镜头。')
    return
  }
  const next = cloneDoc(value)
  const num = nextNoteNumber(next)
  const id = formatNoteId(num)
  const notes = Array.isArray(next.notes) ? next.notes : []
  notes.push({ id, shot: chosenShot, text, status: '待改' })
  next.notes = notes
  next.nextNote = num + 1
  noteTextInput.value = ''
  selectedShot = chosenShot
  if (filter !== '全部' && filter !== '待改') filter = '全部'
  setError('')
  commitDocument(next)
}

function claimNote(id) {
  if (!value) return
  const next = cloneDoc(value)
  const notes = Array.isArray(next.notes) ? next.notes : []
  const target = notes.find((row) => row && row.id === id)
  if (!target || target.deleted === true) return
  target.status = '改中'
  setError('')
  commitDocument(next)
}

function deleteNote(id) {
  if (!value) return
  const next = cloneDoc(value)
  const notes = Array.isArray(next.notes) ? next.notes : []
  const target = notes.find((row) => row && row.id === id)
  if (!target || target.deleted === true) return
  target.deleted = true
  setError('')
  commitDocument(next)
}

/** Marks one Shot for the next render pass without touching any other field of it. */
function markShotForRerender(shotId) {
  if (!value) return
  const next = cloneDoc(value)
  const shots = Array.isArray(next.shots) ? next.shots : []
  for (const shot of shots) {
    if (shot && shot.id === shotId) shot.rerender = true
  }
  next.shots = shots
  setError('已把 ' + shotId + ' 标成要重渲，点「列出要重渲的镜头」看会动到哪些。')
  commitDocument(next)
}

// --- media bridge (chunk-by-chunk base64 decoding) ---------------------------------------------

function decodeBase64Chunk(base64) {
  const binary = atob(base64)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i)
  }
  return out
}

function bytesToBase64(bytes) {
  const step = 16384
  let binary = ''
  for (let i = 0; i < bytes.length; i += step) {
    const slice = bytes.subarray(i, Math.min(bytes.length, i + step))
    for (let j = 0; j < slice.length; j += 1) binary += String.fromCharCode(slice[j])
  }
  return btoa(binary)
}

async function fetchMedia(target) {
  const review = reviewFolder()
  const meta = await orca.plugin.request('media.meta', { review, target })
  if (!meta || meta.ok !== true) {
    return meta || { ok: false, error: { code: 'media-unreadable', message: 'No response.' } }
  }
  const parts = []
  let totalDecoded = 0
  for (let index = 0; index < meta.chunks; index += 1) {
    const chunk = await orca.plugin.request('media.chunk', { review, target, index })
    if (!chunk || chunk.ok !== true) {
      return chunk || { ok: false, error: { code: 'media-unreadable', message: 'Chunk failed.' } }
    }
    const decoded = decodeBase64Chunk(chunk.base64)
    parts.push(decoded)
    totalDecoded += decoded.length
  }
  const bytesOk = totalDecoded === meta.bytes
  if (!bytesOk) {
    return { ok: false, error: { code: 'media-unreadable', message: 'Decoded byte count mismatch.' } }
  }
  const combined = new Uint8Array(totalDecoded)
  let offset = 0
  for (const part of parts) {
    combined.set(part, offset)
    offset += part.length
  }
  return { ok: true, mime: meta.mime, bytes: combined, bytesOk }
}

function mountNoteMedia(container, noteId) {
  const cached = noteMediaCache.get(noteId)
  if (!cached || !cached.ok) return
  const img = document.createElement('img')
  img.alt = noteId
  img.src = 'data:' + cached.mime + ';base64,' + bytesToBase64(cached.bytes)
  container.replaceChildren(img)
}

async function loadNoteMedia(noteId) {
  if (noteMediaCache.has(noteId)) return
  try {
    const answer = await fetchMedia({ kind: 'note', id: noteId })
    if (!answer.ok) {
      noteMediaCache.set(noteId, { ok: false, code: answer.error ? answer.error.code : 'media-unreadable' })
    } else {
      noteMediaCache.set(noteId, { ok: true, mime: answer.mime, bytes: answer.bytes })
    }
  } catch (error) {
    noteMediaCache.set(noteId, { ok: false, code: (error && error.code) || 'media-unreadable' })
  }
  render()
}

/** Draws one Shot's own frame into the preview: a real clip when it has one, a plate when not. */
async function loadShotMedia(shot, container) {
  container.replaceChildren(statePlate('正在读这一镜的画面…'))
  try {
    const answer = await fetchMedia({ kind: 'shot', id: shot.id, clip: shot.clip || '' })
    if (!answer.ok) {
      container.replaceChildren(statePlate('这一镜的画面还读不到，先看下面的批注'))
      return
    }
    const blob = new Blob([answer.bytes], { type: answer.mime })
    const url = URL.createObjectURL(blob)
    objectUrls.push(url)
    if (answer.mime.indexOf('image/') === 0) {
      const img = document.createElement('img')
      img.alt = shot.id
      img.src = url
      container.replaceChildren(img)
      return
    }
    const video = document.createElement('video')
    video.muted = true
    video.playsInline = true
    video.controls = true
    video.src = url
    container.replaceChildren(video)
  } catch {
    container.replaceChildren(statePlate('这一镜的画面还读不到，先看下面的批注'))
  }
}

// --- disk summary & rerender -------------------------------------------------------------------

async function refreshDiskPicture() {
  try {
    const picture = await orca.plugin.request('review.picture', { review: reviewFolder() })
    if (!picture || picture.ok !== true) {
      const code = picture && picture.error ? picture.error.code : 'unavailable'
      diskReading.textContent = '审片目录读不到 · ' + code
      return
    }
    const shotsCount = picture.state ? picture.state.shots.length : 0
    const notesCount = picture.state ? picture.state.notes.length : 0
    const dirsWithImages = Array.isArray(picture.noteDirs)
      ? picture.noteDirs.filter((entry) => entry.images > 0).length
      : 0
    const warningCount = Array.isArray(picture.warnings) ? picture.warnings.length : 0
    diskReading.textContent =
      '磁盘上：' +
      shotsCount +
      ' 个镜头 · ' +
      notesCount +
      ' 条批注 · ' +
      dirsWithImages +
      ' 个批注有图 · ' +
      warningCount +
      ' 条提示'
  } catch (error) {
    diskReading.textContent = '审片目录读不到 · ' + ((error && error.code) || 'error')
  }
}

async function runRerenderPlan() {
  if (!value) return
  rerenderNote.textContent = '正在算…'
  const activeNotes = notesOf(value)
    .filter((row) => row && typeof row.id === 'string' && row.deleted !== true)
    .map((row) => row.id)
  try {
    const answer = await orca.plugin.request('review.rerender', {
      review: reviewFolder(),
      document: value,
      notes: activeNotes,
      neighbors: Boolean(rerenderNeighbors.checked)
    })
    if (!answer || answer.ok !== true) {
      rerenderNote.textContent = '算不出来 · ' + (answer && answer.error ? answer.error.code : 'error')
      return
    }
    lastRerender = answer
    rerenderNote.textContent = '要重渲 ' + answer.affected.length + ' 个 · 不动 ' + answer.untouched.length + ' 个'
    const affectedSet = new Set(answer.affected)
    const next = cloneDoc(value)
    const shots = Array.isArray(next.shots) ? next.shots : []
    for (const shot of shots) {
      if (!shot || typeof shot.id !== 'string') continue
      // Only an affected Shot is touched: an untouched row keeps every field it had, so nothing
      // about it — its clip included — can move because of this request (Spec §4.9.1).
      if (affectedSet.has(shot.id)) shot.rerender = true
    }
    next.shots = shots
    commitDocument(next)
  } catch (error) {
    rerenderNote.textContent = '算不出来 · ' + ((error && error.code) || 'error')
  }
}

// --- rendering ---------------------------------------------------------------------------------

/** The conflict banner: it stops every write, so it says so before saying what to do. */
function renderConflicts() {
  const hasConflicts = conflicts.length > 0
  conflictsSection.hidden = !hasConflicts
  conflictCount.textContent = String(conflicts.length)
  if (!hasConflicts) {
    // A conflict a person answered is worth one line: it says the file was written because of
    // their decision, not by itself (Spec §4.8.4: 冲突解决后再提交).
    if (settled.length > 0) {
      setError('已合并 · ' + settled.length + ' 处冲突按你的选择解决了')
    }
    conflictList.replaceChildren()
    return
  }
  const items = conflicts.map((conflict) => {
    const key = mergeConflictKey(conflict)
    const li = node('li', 'conflict-item')
    li.dataset.conflict = key
    li.appendChild(
      node(
        'span',
        '',
        key + ' · 磁盘上 ' + valueLabel(conflict.outside) + ' · 这里 ' + valueLabel(conflict.mine)
      )
    )

    const actions = node('div', 'conflict-actions')
    const useOutside = node('button', 'btn btn-sm btn-ghost', '用磁盘上的')
    useOutside.type = 'button'
    useOutside.dataset.choice = 'outside'
    useOutside.addEventListener('click', () => resolveConflict(key, 'outside'))

    const keepMine = node('button', 'btn btn-sm btn-accent', '用这里的')
    keepMine.type = 'button'
    keepMine.dataset.choice = 'mine'
    keepMine.addEventListener('click', () => resolveConflict(key, 'mine'))

    actions.appendChild(useOutside)
    actions.appendChild(keepMine)
    li.appendChild(actions)
    return li
  })
  conflictList.replaceChildren.apply(conflictList, items)
}

/** The summary bar: 通过率 first, because that is the one number a person scans for. */
function renderSummary(doc) {
  const { counts, total, rate } = tally(doc)
  edRate.textContent = rate === null ? '—' : rate + '%'
  edCountPending.textContent = String(counts['待改'])
  edCountFixing.textContent = String(counts['改中'])
  edCountRejected.textContent = String(counts['驳回'])
  edCountPassed.textContent = String(counts['已通过'])
  if (rate === null) edRate.textContent = '—'
  return { counts, total }
}

/** The pills: one is pressed at a time, and each says what it narrows to. */
function renderFilters() {
  for (const entry of FILTERS) {
    entry.button.setAttribute('aria-pressed', String(entry.value === filter))
  }
}

/** One Shot in the left column: its timecode, its state, and the first thing to look at. */
function shotItem(shot, notes) {
  const state = shotState(shot, notes)
  const open = notes.filter((row) => row && row.shot === shot.id && row.deleted !== true)

  const button = node('button', 'shot-item')
  button.type = 'button'
  button.dataset.shot = shot.id
  button.setAttribute('aria-selected', String(shot.id === selectedShot))

  const top = node('span', 'si-top')
  top.appendChild(node('span', 'si-id', shot.id))
  top.appendChild(node('span', 'si-time', formatTimecode(shot.k0, fpsOf(value)) + '–' + formatTimecode(shot.k1, fpsOf(value))))
  top.appendChild(badge(NOTE_TONE[state] || 'neutral', state))
  button.appendChild(top)

  const line = typeof shot.vo === 'string' && shot.vo.trim() !== '' ? shot.vo.trim() : ''
  button.appendChild(node('span', 'si-note', line === '' ? (open.length === 0 ? '没有待改的批注' : open.length + ' 条批注') : line))

  button.addEventListener('click', () => {
    selectedShot = shot.id
    previewLoadedKey = ''
    render()
  })
  const li = node('li')
  li.dataset.shot = shot.id
  li.appendChild(button)
  return li
}

/** One Note: what it says, its own picture when the review folder has one, and three buttons. */
function noteCard(note) {
  const state = noteState(note)
  const li = node('li', 'card note')
  li.dataset.note = note.id
  li.dataset.status = state

  const top = node('span', 'note-top')
  top.appendChild(node('span', 'note-id', note.id))
  if (typeof note.shot === 'string' && note.shot !== '') top.appendChild(node('span', 'note-shot', note.shot))
  top.appendChild(badge(NOTE_TONE[state] || 'neutral', state))
  li.appendChild(top)

  li.appendChild(node('span', 'note-text', typeof note.text === 'string' ? note.text : ''))

  const media = node('div', 'note-media')
  mountNoteMedia(media, note.id)
  li.appendChild(media)

  const actions = node('span', 'note-actions')
  // 认领 is the act of taking a Note on; once it is 改中 there is nothing left to claim, so the
  // button is not drawn rather than drawn disabled — a dead control reads as a broken page.
  if (state !== '改中') {
    const claim = node('button', 'btn btn-primary btn-sm', '认领')
    claim.type = 'button'
    claim.dataset.action = 'claim'
    claim.addEventListener('click', () => claimNote(note.id))
    actions.appendChild(claim)
  }
  const rerender = node('button', 'btn btn-ghost btn-sm', '重新渲染此镜')
  rerender.type = 'button'
  rerender.dataset.action = 'rerender'
  rerender.addEventListener('click', () => (note.shot ? markShotForRerender(note.shot) : setError('这条批注没写属于哪个镜头。')))
  actions.appendChild(rerender)

  const remove = node('button', 'linkbtn danger', '删除')
  remove.type = 'button'
  remove.dataset.action = 'delete'
  remove.addEventListener('click', () => deleteNote(note.id))
  actions.appendChild(remove)

  li.appendChild(actions)
  return li
}

/**
 * The 已删除 fold. A deleted Note is a record of what a person decided, so it keeps its words and
 * loses everything else: no 认领, no 重新渲染, no 删除. This is the one place on the page where no
 * button is rendered at all.
 */
function deletedRow(note) {
  const row = node('div', 'del-row')
  row.dataset.note = note.id
  row.appendChild(node('span', 'note-id', note.id))
  row.appendChild(node('span', 'del-text', typeof note.text === 'string' ? note.text : ''))
  row.appendChild(badge('neutral', '已删除'))
  return row
}

function renderDeleted(notes) {
  const deleted = notes.filter((note) => note && note.deleted === true)
  deletedSection.hidden = deleted.length === 0
  deletedSummary.textContent = '已删除 (' + deleted.length + ')'
  deletedList.replaceChildren.apply(deletedList, deleted.map(deletedRow))
}

/** The selected Shot's frame, its timecode, and the way back to a picture when one is missing. */
function renderPreview(doc) {
  const shots = shotsOf(doc)
  const shot = shots.find((one) => one && one.id === selectedShot) || null
  if (!shot) {
    previewCaption.textContent = ''
    previewMedia.replaceChildren(statePlate(shots.length === 0 ? '这份文档里还没有镜头' : '这个筛选下没有镜头'))
    return
  }
  const fps = fpsOf(doc)
  previewCaption.textContent =
    shot.id + ' · ' + formatTimecode(shot.k0, fps) + '–' + formatTimecode(shot.k1, fps)
  if (typeof shot.clip !== 'string' || shot.clip.trim() === '') {
    previewMedia.replaceChildren(statePlate('这一镜还没有渲染出画面'))
    return
  }
  const key = shot.id + '|' + shot.clip
  if (previewLoadedKey === key) return
  previewLoadedKey = key
  void loadShotMedia(shot, previewMedia)
}

function renderShots(doc) {
  const shots = shotsOf(doc)
  const notes = notesOf(doc)
  const visible = shots.filter((shot) => shot && (filter === '全部' || shotState(shot, notes) === filter))
  // A filter that hides the selected Shot must not leave a preview of something the list no longer
  // offers: the selection follows the list.
  if (!visible.some((shot) => shot.id === selectedShot)) {
    selectedShot = visible.length > 0 ? visible[0].id : ''
    previewLoadedKey = ''
  }
  edShotsCount.textContent = visible.length + ' / ' + shots.length
  shotsList.replaceChildren.apply(shotsList, visible.map((shot) => shotItem(shot, notes)))

  const chosen = noteShotSelect.value
  const options = shots.map((shot) => {
    const option = document.createElement('option')
    option.value = shot.id
    option.textContent = shot.id
    return option
  })
  noteShotSelect.replaceChildren.apply(noteShotSelect, options)
  if (chosen && shots.some((shot) => shot.id === chosen)) noteShotSelect.value = chosen
  else if (selectedShot !== '') noteShotSelect.value = selectedShot
  else if (shots.length > 0) noteShotSelect.value = shots[0].id
}

function renderNotes(doc) {
  const notes = notesOf(doc)
  const open = notes.filter((note) => note && note.deleted !== true)
  const visible = filter === '全部' ? open : open.filter((note) => noteState(note) === filter)
  edNotesCount.textContent = visible.length + ' 条'
  if (visible.length === 0) {
    notesList.replaceChildren(node('li', 'hint', filter === '全部' ? '还没有批注。' : '这个筛选下没有批注。'))
    return
  }
  notesList.replaceChildren.apply(notesList, visible.map(noteCard))
}

function renderRerender() {
  if (!lastRerender) {
    rerenderList.replaceChildren()
    return
  }
  const products = Array.isArray(lastRerender.products) ? lastRerender.products : []
  const affectedSet = new Set(Array.isArray(lastRerender.affected) ? lastRerender.affected : [])
  const items = products.map((product) => {
    const kind = affectedSet.has(product.shot) ? '重渲' : '不动'
    const digest = product.sha256 ? product.sha256.slice(0, 12) : '—'
    return node('li', 'rerender-row', product.shot + ' · ' + kind + ' · ' + digest)
  })
  rerenderList.replaceChildren.apply(rerenderList, items)
}

function render() {
  renderConflicts()
  renderFilters()
  if (!value) {
    editorPhase.textContent = '空文档'
    edRate.textContent = '—'
    shotsList.replaceChildren()
    notesList.replaceChildren()
    deletedSection.hidden = true
    previewMedia.replaceChildren(statePlate('还没有载入文档'))
    previewCaption.textContent = ''
    renderRerender()
    return
  }

  const notes = notesOf(value)
  const { total } = renderSummary(value)
  editorPhase.textContent = conflicts.length > 0 ? '有冲突' : total === 0 ? '还没有镜头' : '已载入'
  renderShots(value)
  renderNotes(value)
  renderDeleted(notes)
  renderPreview(value)
  renderRerender()

  if (!autoNoteMediaRequested) {
    autoNoteMediaRequested = true
    const previewNotes = notes
      .filter((row) => row && typeof row.id === 'string' && row.deleted !== true)
      .slice(0, 3)
    for (const row of previewNotes) void loadNoteMedia(row.id)
  }
  if (!diskPictureRequested) {
    diskPictureRequested = true
    void refreshDiskPicture()
  }
  // A dot with no words beside it reads as a panel whose status never arrived.
  if (editorNote.textContent === '') editorNote.textContent = '就绪'
}

// --- session boot ------------------------------------------------------------------------------

function decodeDocument(content) {
  if (!content || content.kind !== 'text') {
    throw new TypeError('a review document is JSON text, not bytes')
  }
  const parsed = JSON.parse(content.text)
  if (!isObject(parsed)) {
    throw new TypeError('a review document holds a JSON object')
  }
  return parsed
}

function encodeDocument(doc) {
  return { kind: 'text', text: JSON.stringify(doc, null, 2) + '\n' }
}

function handleMerge(base, outside, mine) {
  mergeSides = { base, outside, mine }
  const report = mergeReview(base, outside, mine, resolutions)
  conflicts = report.conflicts
  settled = report.settled
  value = report.document
  render()
  if (report.conflicts.length > 0) {
    throw new MergeConflictError(report.conflicts)
  }
  mergeSides = null
  resolutions = {}
  return report.document
}

noteAddButton.addEventListener('click', addNote)
rerenderPlanButton.addEventListener('click', () => void runRerenderPlan())
for (const entry of FILTERS) {
  entry.button.addEventListener('click', () => {
    filter = entry.value
    render()
  })
}

async function boot() {
  if (!orca || !orca.document || typeof orca.document.session !== 'function') {
    editorPhase.textContent = '不可用'
    setError('这个框架没有文档会话，审片台打不开。')
    return
  }
  try {
    session = await orca.document.session({
      decode: decodeDocument,
      encode: encodeDocument,
      merge: handleMerge
    })
    value = cloneDoc(session.value)
    if (typeof session.onReplace === 'function') {
      session.onReplace((replaced) => {
        value = cloneDoc(replaced)
        conflicts = []
        settled = []
        mergeSides = null
        resolutions = {}
        render()
      })
    }
    render()
  } catch (error) {
    editorPhase.textContent = '打不开'
    setError('审片台载入失败 · ' + ((error && error.code) || (error && error.message) || 'error'))
    return
  }
}

void boot()
