/* global orca */
// Native Review Desk custom editor (Spec §4.9.1, M2-2, ADR-0007, ADR-0008).
// Classic script: no import or export, no absolute paths, no localhost URLs. Media arrives from the
// worker in independently padded base64 chunks decoded one chunk at a time, and any unresolved
// merge conflict throws out of `session.merge` so Orca writes nothing until a person resolves it.

const editorPhase = document.getElementById('editor-phase')
const conflictsSection = document.getElementById('conflicts')
const conflictCount = document.getElementById('conflict-count')
const conflictList = document.getElementById('conflict-list')
const documentSummary = document.getElementById('document-summary')
const shotsList = document.getElementById('shots')
const notesList = document.getElementById('notes')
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

// --- editor state ------------------------------------------------------------------------------

let session = null
let value = null
let conflicts = []
let settled = []
let resolutions = {}
let mergeSides = null
let lastRerender = null
let autoNoteMediaRequested = false
let diskPictureRequested = false
const noteMediaCache = new Map()
const objectUrls = []

function cloneDoc(doc) {
  return JSON.parse(JSON.stringify(doc))
}

function setError(message) {
  editorNote.textContent = message || ''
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

function formatSeconds(frame, fps) {
  if (typeof frame !== 'number' || !Number.isFinite(frame)) return '?'
  return (frame / fps).toFixed(2) + 's'
}

function valueLabel(item) {
  if (item === undefined) return 'absent'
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
        setError('Could not save resolved merge · ' + (error && error.code ? error.code : 'error'))
      })
    }
    setError('All conflicts resolved and saved.')
  }
}

function addNote() {
  if (!value) return
  const text = (noteTextInput.value || '').trim()
  if (text === '') {
    setError('Enter note text before adding a note.')
    return
  }
  const shots = shotsOf(value)
  const chosenShot = noteShotSelect.value || (shots[0] && shots[0].id) || ''
  if (chosenShot === '') {
    setError('Select a shot for the new note.')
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
  if (!cached) return
  if (!cached.ok) {
    container.textContent = cached.code
    return
  }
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

async function loadShotMedia(shot, container) {
  container.textContent = 'Loading…'
  try {
    const answer = await fetchMedia({ kind: 'shot', id: shot.id, clip: shot.clip || '' })
    if (!answer.ok) {
      container.textContent = answer.error ? answer.error.code : 'media-unreadable'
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
  } catch (error) {
    container.textContent = (error && error.code) || 'media-unreadable'
  }
}

// --- disk summary & rerender -------------------------------------------------------------------

async function refreshDiskPicture() {
  try {
    const picture = await orca.plugin.request('review.picture', { review: reviewFolder() })
    if (!picture || picture.ok !== true) {
      const code = picture && picture.error ? picture.error.code : 'unavailable'
      diskReading.textContent = 'Review folder unavailable · ' + code
      return
    }
    const shotsCount = picture.state ? picture.state.shots.length : 0
    const notesCount = picture.state ? picture.state.notes.length : 0
    const dirsWithImages = Array.isArray(picture.noteDirs)
      ? picture.noteDirs.filter((entry) => entry.images > 0).length
      : 0
    const warningCount = Array.isArray(picture.warnings) ? picture.warnings.length : 0
    diskReading.textContent =
      'On disk: ' +
      shotsCount +
      ' shots · ' +
      notesCount +
      ' notes · ' +
      dirsWithImages +
      ' note folders with images · ' +
      warningCount +
      ' warning' +
      (warningCount === 1 ? '' : 's')
  } catch (error) {
    diskReading.textContent = 'Review folder unavailable · ' + ((error && error.code) || 'error')
  }
}

async function runRerenderPlan() {
  if (!value) return
  rerenderNote.textContent = 'Planning…'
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
      rerenderNote.textContent = 'Rerender failed · ' + (answer && answer.error ? answer.error.code : 'error')
      return
    }
    lastRerender = answer
    rerenderNote.textContent =
      answer.affected.length + ' affected · ' + answer.untouched.length + ' untouched'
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
    rerenderNote.textContent = 'Rerender failed · ' + ((error && error.code) || 'error')
  }
}

// --- rendering ---------------------------------------------------------------------------------

function renderConflicts() {
  const hasConflicts = conflicts.length > 0
  conflictsSection.hidden = !hasConflicts
  conflictCount.textContent = String(conflicts.length)
  if (!hasConflicts) {
    // A conflict a person answered is worth one line: it says the file was written because of
    // their decision, not by itself (Spec §4.8.4: 冲突解决后再提交).
    if (settled.length > 0) {
      setError(`Merged · ${settled.length} conflict(s) resolved`)
    }
    conflictList.replaceChildren()
    return
  }
  const items = conflicts.map((conflict) => {
    const key = mergeConflictKey(conflict)
    const li = document.createElement('li')
    li.className = 'conflict-item'
    li.dataset.conflict = key

    const label = document.createElement('span')
    label.textContent =
      key +
      ' · on disk ' +
      valueLabel(conflict.outside) +
      ' · here ' +
      valueLabel(conflict.mine)

    const actions = document.createElement('div')
    actions.className = 'conflict-actions'

    const useOutside = document.createElement('button')
    useOutside.type = 'button'
    useOutside.className = 'action'
    useOutside.dataset.choice = 'outside'
    useOutside.textContent = 'Use on-disk'
    useOutside.addEventListener('click', () => resolveConflict(key, 'outside'))

    const keepMine = document.createElement('button')
    keepMine.type = 'button'
    keepMine.className = 'action'
    keepMine.dataset.choice = 'mine'
    keepMine.textContent = 'Keep here'
    keepMine.addEventListener('click', () => resolveConflict(key, 'mine'))

    actions.appendChild(useOutside)
    actions.appendChild(keepMine)
    li.appendChild(label)
    li.appendChild(actions)
    return li
  })
  conflictList.replaceChildren.apply(conflictList, items)
}

function renderShots(doc) {
  const fps = fpsOf(doc)
  const shots = shotsOf(doc)
  const rows = shots.map((shot) => {
    const li = document.createElement('li')
    li.className = 'shot'
    li.dataset.shot = shot.id

    const head = document.createElement('div')
    head.className = 'shot-head'
    const title = document.createElement('span')
    title.className = 'shot-id'
    title.textContent =
      shot.id +
      ' · ' +
      formatSeconds(shot.k0, fps) +
      '–' +
      formatSeconds(shot.k1, fps)
    head.appendChild(title)

    const status = document.createElement('span')
    status.className = 'reading'
    status.textContent = typeof shot.status === 'string' ? shot.status : 'none'
    head.appendChild(status)

    if (shot.rerender === true) {
      const badge = document.createElement('span')
      badge.className = 'shot-badge'
      badge.textContent = 'rerender'
      head.appendChild(badge)
    }
    li.appendChild(head)

    if (typeof shot.vo === 'string' && shot.vo !== '') {
      const vo = document.createElement('span')
      vo.className = 'reading'
      vo.textContent = shot.vo
      li.appendChild(vo)
    }

    const media = document.createElement('div')
    media.className = 'shot-media'
    media.dataset.shot = shot.id
    if (typeof shot.clip === 'string' && shot.clip.trim() !== '') {
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'action'
      button.textContent = 'Show frame'
      button.addEventListener('click', () => void loadShotMedia(shot, media))
      media.appendChild(button)
    }
    li.appendChild(media)
    return li
  })
  shotsList.replaceChildren.apply(shotsList, rows)

  const selected = noteShotSelect.value
  const options = shots.map((shot) => {
    const option = document.createElement('option')
    option.value = shot.id
    option.textContent = shot.id
    return option
  })
  noteShotSelect.replaceChildren.apply(noteShotSelect, options)
  if (selected && shots.some((shot) => shot.id === selected)) {
    noteShotSelect.value = selected
  } else if (shots.length > 0) {
    noteShotSelect.value = shots[0].id
  }
}

function renderNotes(doc) {
  const notes = notesOf(doc)
  const rows = notes.map((note) => {
    const isDeleted = note.deleted === true
    const li = document.createElement('li')
    li.className = 'note-row'
    li.dataset.note = note.id
    li.dataset.deleted = String(isDeleted)

    const head = document.createElement('div')
    head.className = 'note-head'
    const id = document.createElement('span')
    id.className = 'note-id'
    id.textContent = note.id + (note.shot ? ' · ' + note.shot : '')
    head.appendChild(id)

    const status = document.createElement('span')
    status.className = 'reading'
    status.textContent = isDeleted ? 'deleted' : (typeof note.status === 'string' ? note.status : '待改')
    head.appendChild(status)
    li.appendChild(head)

    const text = document.createElement('span')
    text.className = 'reading'
    text.textContent = typeof note.text === 'string' ? note.text : ''
    li.appendChild(text)

    const media = document.createElement('div')
    media.className = 'note-media'
    mountNoteMedia(media, note.id)
    li.appendChild(media)

    const actions = document.createElement('div')
    actions.className = 'note-actions'

    const claim = document.createElement('button')
    claim.type = 'button'
    claim.className = 'action'
    claim.dataset.action = 'claim'
    claim.textContent = 'Claim'
    claim.disabled = isDeleted
    claim.addEventListener('click', () => claimNote(note.id))

    const remove = document.createElement('button')
    remove.type = 'button'
    remove.className = 'action'
    remove.dataset.action = 'delete'
    remove.textContent = 'Delete'
    remove.disabled = isDeleted
    remove.addEventListener('click', () => deleteNote(note.id))

    actions.appendChild(claim)
    actions.appendChild(remove)
    li.appendChild(actions)
    return li
  })
  notesList.replaceChildren.apply(notesList, rows)
}

function renderRerender() {
  if (!lastRerender) {
    rerenderList.replaceChildren()
    return
  }
  const products = Array.isArray(lastRerender.products) ? lastRerender.products : []
  const affectedSet = new Set(Array.isArray(lastRerender.affected) ? lastRerender.affected : [])
  const items = products.map((product) => {
    const li = document.createElement('li')
    li.className = 'rerender-row'
    const kind = affectedSet.has(product.shot) ? 'rerender' : 'untouched'
    const digest = product.sha256 ? product.sha256.slice(0, 12) : '—'
    li.textContent = product.shot + ' · ' + kind + ' · ' + digest
    return li
  })
  rerenderList.replaceChildren.apply(rerenderList, items)
}

function render() {
  if (!value) {
    editorPhase.textContent = 'Empty'
    documentSummary.textContent = 'No document loaded.'
    renderConflicts()
    shotsList.replaceChildren()
    notesList.replaceChildren()
    renderRerender()
    return
  }
  const shots = shotsOf(value)
  const notes = notesOf(value)
  const next = nextNoteNumber(value)
  editorPhase.textContent = conflicts.length > 0 ? 'Conflict' : 'Ready'
  documentSummary.textContent =
    shots.length + ' shots · ' + notes.length + ' notes · nextNote ' + next
  renderConflicts()
  renderShots(value)
  renderNotes(value)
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

async function boot() {
  if (!orca || !orca.document || typeof orca.document.session !== 'function') {
    editorPhase.textContent = 'Unavailable'
    setError('This frame has no document session.')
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
    editorPhase.textContent = 'Error'
    setError((error && error.message) || 'Could not open review document.')
  }
}

void boot()
