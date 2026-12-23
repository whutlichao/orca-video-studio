// Unit and seam tests for the native Review Desk (Spec §4.9.1, M2-2, ADR-0007, ADR-0008).
// Covers chunk-by-chunk base64 decoding, path-escape guards, zero absolute paths/localhost URLs,
// the real episode.js running in a node:vm DOM stand-in, parity with src/merge.ts, Rerender
// hashing, and read-only compatibility with legacy review folders.
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import type { JsonValue } from 'orca'
import { assert, test } from 'orca/testing'
import { mergeConflictKey, mergeDocuments, type MergeDocument } from './merge.ts'
import {
  MEDIA_CHUNK_BYTES,
  planMedia,
  planRerender,
  readMediaChunk,
  readReviewFolder,
  rerenderShots,
  type MediaScope,
  type ReviewDocument
} from './review-editor.ts'

const SRC_DIR = fileURLToPath(new URL('.', import.meta.url))
const EPISODE_HTML = readFileSync(join(SRC_DIR, 'episode.html'), 'utf8')
const EPISODE_JS = readFileSync(join(SRC_DIR, 'episode.js'), 'utf8')

function withTempDir(run: (dir: string) => void | Promise<void>): Promise<void> | void {
  const dir = mkdtempSync(join(tmpdir(), 'orca-review-editor-'))
  const cleanup = () => rmSync(dir, { recursive: true, force: true })
  try {
    const result = run(dir)
    if (result instanceof Promise) {
      return result.finally(cleanup)
    }
    cleanup()
  } catch (error) {
    cleanup()
    throw error
  }
}

function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function deterministicBytes(length: number): Buffer {
  const out = Buffer.alloc(length)
  let state = 0x12345678
  for (let i = 0; i < length; i += 1) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    out[i] = (state >>> 24) & 0xff
  }
  return out
}

function decodeBase64Chunk(base64: string): Uint8Array {
  const binary = atob(base64)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i)
  return out
}

function assertNoForbiddenStrings(value: unknown, trail = 'root'): void {
  if (typeof value === 'string') {
    assert.ok(!value.startsWith('/'), `${trail} must not start with "/": ${value}`)
    const scheme = /^[a-z]+:\/\/(?!data:|blob:)/i
    assert.ok(!scheme.test(value), `${trail} must not contain a non-data/blob URL: ${value}`)
    return
  }
  if (Array.isArray(value)) {
    for (const [index, entry] of value.entries()) assertNoForbiddenStrings(entry, `${trail}[${index}]`)
    return
  }
  if (typeof value === 'object' && value !== null) {
    for (const [key, entry] of Object.entries(value)) assertNoForbiddenStrings(entry, `${trail}.${key}`)
  }
}

// --- 1. chunk-by-chunk base64 decoding (D3) -----------------------------------------------------

test('planMedia and readMediaChunk split 213066 bytes into 14 independently padded chunks', () => {
  withTempDir((dir) => {
    const clipsDir = join(dir, 'clips')
    mkdirSync(clipsDir, { recursive: true })
    const source = deterministicBytes(213066)
    writeFileSync(join(clipsDir, 'S01.mp4'), source)

    const scope: MediaScope = { root: dir, reviewFolder: 'review' }
    const target = { kind: 'shot' as const, id: 'S01', clip: 'clips/S01.mp4' }
    const meta = planMedia(scope, target)
    assert.equal(meta.ok, true)
    if (!meta.ok) return

    assert.equal(meta.chunks, 14)
    assert.equal(meta.bytes, 213066)
    assert.equal(meta.chunkSize, MEDIA_CHUNK_BYTES)
    assert.equal(meta.mime, 'video/mp4')
    assert.equal(meta.sha256, sha256Hex(source))

    const rawChunks: string[] = []
    const parts: Uint8Array[] = []
    let decodedLength = 0
    for (let index = 0; index < meta.chunks; index += 1) {
      const chunk = readMediaChunk(scope, target, index)
      assert.equal(chunk.ok, true)
      if (!chunk.ok) return
      assert.equal(chunk.index, index)
      assert.equal(chunk.total, 14)
      rawChunks.push(chunk.base64)
      const bytes = decodeBase64Chunk(chunk.base64)
      assert.equal(bytes.length, chunk.bytes)
      parts.push(bytes)
      decodedLength += bytes.length
    }

    assert.equal(decodedLength, source.length)
    const combined = new Uint8Array(decodedLength)
    let offset = 0
    for (const part of parts) {
      combined.set(part, offset)
      offset += part.length
    }
    assert.equal(sha256Hex(combined), meta.sha256)

    // Real D3 bug: concatenating independently padded base64 chunks breaks a single atob().
    const joined = rawChunks.join('')
    assert.throws(() => atob(joined), (error: unknown) => {
      return error instanceof Error && error.name === 'InvalidCharacterError'
    })
  })
})

// --- 2. path guards and error codes ------------------------------------------------------------

test('planMedia and readMediaChunk refuse escaped, missing, out-of-range and rootless requests', () => {
  withTempDir((dir) => {
    const scope: MediaScope = { root: dir, reviewFolder: 'review' }

    const abs = planMedia(scope, { kind: 'shot', id: 'S01', clip: '/etc/passwd.mp4' })
    assert.equal(abs.ok, false)
    if (!abs.ok) assert.equal(abs.error.code, 'media-path-escaped')

    const parent = planMedia(scope, { kind: 'shot', id: 'S01', clip: '../outside.mp4' })
    assert.equal(parent.ok, false)
    if (!parent.ok) assert.equal(parent.error.code, 'media-path-escaped')

    const missing = planMedia(scope, { kind: 'shot', id: 'S01', clip: 'clips/nope.mp4' })
    assert.equal(missing.ok, false)
    if (!missing.ok) assert.equal(missing.error.code, 'media-missing')

    const noRoot = planMedia({ root: null, reviewFolder: 'review' }, { kind: 'shot', id: 'S01', clip: 'clips/S01.mp4' })
    assert.equal(noRoot.ok, false)
    if (!noRoot.ok) assert.equal(noRoot.error.code, 'review-root-missing')

    mkdirSync(join(dir, 'clips'), { recursive: true })
    writeFileSync(join(dir, 'clips', 'S01.mp4'), deterministicBytes(100))
    const outOfRange = readMediaChunk(scope, { kind: 'shot', id: 'S01', clip: 'clips/S01.mp4' }, 1)
    assert.equal(outOfRange.ok, false)
    if (!outOfRange.ok) assert.equal(outOfRange.error.code, 'media-chunk-out-of-range')
  })
})

// --- 3. zero absolute paths / zero localhost URLs ----------------------------------------------

test('episode frame sources and worker answers contain no absolute paths or localhost URLs', () => {
  for (const [name, source] of [
    ['episode.html', EPISODE_HTML],
    ['episode.js', EPISODE_JS]
  ] as const) {
    assert.ok(!source.includes('http://127.0.0.1'), `${name} must not contain http://127.0.0.1`)
    assert.ok(!source.includes('localhost:'), `${name} must not contain localhost:`)
    assert.ok(!source.includes('127.0.0.1:4736'), `${name} must not contain 127.0.0.1:4736`)
    assert.ok(!source.includes('ws://'), `${name} must not contain ws://`)
    assert.ok(!/['"`]\/Users/.test(source), `${name} must not contain /Users string literal`)
    assert.ok(!/['"`]\/tmp/.test(source), `${name} must not contain /tmp string literal`)
  }

  withTempDir((dir) => {
    mkdirSync(join(dir, 'clips'), { recursive: true })
    mkdirSync(join(dir, 'review', 'notes', 'N001'), { recursive: true })
    writeFileSync(join(dir, 'clips', 'S01.mp4'), deterministicBytes(64))
    writeFileSync(join(dir, 'review', 'notes', 'N001', 'annotated.png'), deterministicBytes(32))
    writeFileSync(join(dir, 'review', 'state.json'), JSON.stringify({ shots: [{ id: 'S01' }], notes: [{ id: 'N001', shot: 'S01', status: '待改' }], nextNote: 2 }))
    writeFileSync(join(dir, 'review', 'queue.jsonl'), JSON.stringify({ id: 'N001' }) + '\n')

    const scope: MediaScope = { root: dir, reviewFolder: 'review' }
    const doc: ReviewDocument = {
      shots: [{ id: 'S01', k0: 0, k1: 30, clip: 'clips/S01.mp4' }],
      notes: [{ id: 'N001', shot: 'S01', text: 'fix', status: '待改' }],
      nextNote: 2
    }

    assertNoForbiddenStrings(planMedia(scope, { kind: 'shot', id: 'S01', clip: 'clips/S01.mp4' }), 'planMedia')
    assertNoForbiddenStrings(readMediaChunk(scope, { kind: 'shot', id: 'S01', clip: 'clips/S01.mp4' }, 0), 'readMediaChunk')
    assertNoForbiddenStrings(readReviewFolder(scope), 'readReviewFolder')
    assertNoForbiddenStrings(rerenderShots(scope, doc), 'rerenderShots')
  })
})

// --- 4. episode.js DOM stand-in inside node:vm -------------------------------------------------

class FakeElement {
  tagName: string
  id: string
  className = ''
  hidden = false
  disabled = false
  checked = false
  value = ''
  type = ''
  alt = ''
  src = ''
  muted = false
  playsInline = false
  controls = false
  dataset: Record<string, string> = {}
  attributes: Record<string, string> = {}
  children: FakeElement[] = []
  ownText = ''
  listeners = new Map<string, Array<(event?: unknown) => unknown>>()

  constructor(tagName: string, id = '') {
    this.tagName = tagName
    this.id = id
  }

  get textContent(): string {
    if (this.children.length === 0) return this.ownText
    return this.children.map((child) => child.textContent).join(' ')
  }

  set textContent(next: string) {
    this.ownText = String(next ?? '')
    this.children = []
  }

  appendChild(child: FakeElement): FakeElement {
    this.children.push(child)
    return child
  }

  replaceChildren(...children: FakeElement[]): void {
    this.children = [...children]
  }

  setAttribute(name: string, value: string): void {
    this.attributes[name] = String(value)
  }

  getAttribute(name: string): string | null {
    return name in this.attributes ? this.attributes[name] : null
  }

  addEventListener(type: string, handler: (event?: unknown) => unknown): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), handler])
  }

  fire(type: string): void {
    for (const handler of this.listeners.get(type) ?? []) {
      handler({ type, target: this, currentTarget: this, preventDefault() {} })
    }
  }

  descendants(): FakeElement[] {
    return this.children.flatMap((child) => [child, ...child.descendants()])
  }
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

const FIXTURE_DOC: ReviewDocument = {
  schemaVersion: 1,
  fps: 30,
  review: 'review',
  shots: [
    { id: 'S01', k0: 0, k1: 90, vo: 'Intro', status: 'none' },
    { id: 'S02', k0: 90, k1: 180, vo: 'Middle', status: 'none' },
    { id: 'S03', k0: 180, k1: 270, vo: 'Outro', status: 'none' }
  ],
  notes: [
    { id: 'N001', shot: 'S01', text: 'Too slow', status: '待改' },
    { id: 'N002', shot: 'S02', text: 'Caption offset', status: '待改' },
    { id: 'N003', shot: 'S03', text: 'Jitter', status: '待改' }
  ],
  nextNote: 4
}

/**
 * The bridge answers `plugin.request` for a test: `media.meta` / `media.chunk` / `review.picture` /
 * `review.rerender`. The default answers "no media", so a case that is not about bytes stays short.
 */
type BridgeResponder = (name: string, input: Record<string, unknown>) => unknown

/** What the frame asked for, in order, so a case can prove which chunks it read. */
type BridgeCall = { name: string; input: Record<string, unknown> }

function loadEpisodeFrame(initialDoc: ReviewDocument, respond?: BridgeResponder) {
  const ids = [
    'editor-phase',
    'conflicts',
    'conflict-count',
    'conflict-list',
    'ed-rate',
    'ed-count-pending',
    'ed-count-fixing',
    'ed-count-rejected',
    'ed-count-passed',
    'ed-shots-count',
    'ed-notes-count',
    'shots',
    'notes',
    'deleted-section',
    'deleted-summary',
    'deleted-list',
    'preview-media',
    'preview-caption',
    'ed-filter-all',
    'ed-filter-pending',
    'ed-filter-fixing',
    'ed-filter-rejected',
    'ed-filter-passed',
    'note-shot',
    'note-text',
    'note-add',
    'rerender-neighbors',
    'rerender-plan',
    'rerender-list',
    'rerender-note',
    'disk-reading',
    'editor-note'
  ]
  const byId = new Map<string, FakeElement>()
  for (const id of ids) {
    assert.ok(EPISODE_HTML.includes(`id="${id}"`), `episode.html must declare #${id}`)
    const tag = id.startsWith('ed-filter-') || id === 'note-add' || id === 'rerender-plan' ? 'button' : 'div'
    byId.set(id, new FakeElement(tag, id))
  }
  byId.get('conflicts')!.hidden = true
  byId.get('deleted-section')!.hidden = true

  const document = {
    createElement(tag: string) {
      return new FakeElement(tag)
    },
    getElementById(id: string) {
      const el = byId.get(id)
      if (!el) throw new Error(`episode.js requested unknown #${id}`)
      return el
    }
  }

  const calls: BridgeCall[] = []
  const objectUrls: Array<{ url: string; type: string; size: number }> = []
  let objectUrlCount = 0

  let current = structuredClone(initialDoc)
  let mergeFn: ((base: ReviewDocument, outside: ReviewDocument, mine: ReviewDocument) => ReviewDocument) | null = null
  const changes: ReviewDocument[] = []
  let flushCount = 0

  const session = {
    get value() {
      return current
    },
    readOnly: false,
    change(next: ReviewDocument) {
      changes.push(structuredClone(next))
      current = structuredClone(next)
    },
    flush() {
      flushCount += 1
      return Promise.resolve()
    },
    onReplace() {
      return { dispose() {} }
    },
    dispose() {}
  }

  const orca = {
    document: {
      session(options: { merge: typeof mergeFn }) {
        mergeFn = options.merge
        return Promise.resolve(session)
      }
    },
    plugin: {
      request(name: string, input: Record<string, unknown>) {
        calls.push({ name, input })
        if (respond !== undefined) return Promise.resolve(respond(name, input))
        if (name === 'review.picture') {
          return Promise.resolve({ ok: true, reviewFolder: 'review', state: { shots: ['S01', 'S02', 'S03'], notes: [], nextNote: 4 }, queue: [], noteDirs: [], warnings: [] })
        }
        return Promise.resolve({ ok: false, error: { code: 'media-missing', message: 'stub' } })
      },
      on() {
        return { dispose() {} }
      }
    }
  }

  // A stand-in for the frame's `URL`: D3 says a clip is drawn from `blob:`, never from a server,
  // and the stand-in keeps the Blob so a case can check the bytes that became the picture.
  const urlApi = {
    createObjectURL(blob: Blob) {
      objectUrlCount += 1
      const url = `blob:test-${objectUrlCount}`
      objectUrls.push({ url, type: blob.type, size: blob.size })
      return url
    },
    revokeObjectURL() {}
  }

  const context: Record<string, unknown> = {
    document,
    orca,
    atob,
    btoa,
    URL: urlApi,
    Blob,
    Uint8Array,
    console
  }
  runInNewContext(EPISODE_JS, context)

  return {
    byId,
    changes,
    calls,
    objectUrls,
    getFlushCount: () => flushCount,
    getMerge: () => mergeFn,
    getCurrent: () => current,
    globalMerge: () =>
      context.__reviewMerge as (
        base: ReviewDocument,
        outside: ReviewDocument,
        mine: ReviewDocument,
        resolutions?: Record<string, 'mine' | 'outside'>
      ) => { document: ReviewDocument; conflicts: Array<{ table: string; id: string; field: string }>; settled: unknown[] }
  }
}

test('episode.js renders shots and notes, adds/deletes/claims without renumbering, and blocks writes on conflict', async () => {
  const frame = loadEpisodeFrame(FIXTURE_DOC)
  await settle()

  const shotsText = frame.byId.get('shots')!.textContent
  const notesText = frame.byId.get('notes')!.textContent
  for (const id of ['S01', 'S02', 'S03']) assert.ok(shotsText.includes(id), `should render ${id}`)
  for (const id of ['N001', 'N002', 'N003']) assert.ok(notesText.includes(id), `should render ${id}`)

  // Add note -> N004, nextNote -> 5, existing ids untouched.
  frame.byId.get('note-shot')!.value = 'S02'
  frame.byId.get('note-text')!.value = 'New remark'
  frame.byId.get('note-add')!.fire('click')
  await settle()

  const afterAdd = frame.changes[frame.changes.length - 1]
  const addedNotes = afterAdd.notes as Array<Record<string, unknown>>
  assert.deepEqual(addedNotes.map((row) => row.id), ['N001', 'N002', 'N003', 'N004'])
  assert.equal(afterAdd.nextNote, 5)

  // Delete N002 -> tombstone kept, id unchanged, nextNote unchanged.
  const n002Row = frame.byId.get('notes')!.children.find((row) => row.dataset.note === 'N002')
  assert.ok(n002Row)
  const deleteBtn = n002Row!.descendants().find((el) => el.dataset.action === 'delete')
  assert.ok(deleteBtn)
  deleteBtn!.fire('click')
  await settle()

  // A deleted Note leaves the working list and lands in 已删除 (N), greyed and struck through.
  assert.equal(
    frame.byId.get('notes')!.children.some((row) => row.dataset.note === 'N002'),
    false,
    'a deleted note is not in the working list any more'
  )
  assert.equal(frame.byId.get('deleted-section')!.hidden, false)
  assert.equal(frame.byId.get('deleted-summary')!.textContent, '已删除 (1)')
  const folded = frame.byId.get('deleted-list')!.children.find((row) => row.dataset.note === 'N002')
  assert.ok(folded, 'the deleted note keeps its id in the fold')

  const afterDelete = frame.changes[frame.changes.length - 1]
  const deletedNotes = afterDelete.notes as Array<Record<string, unknown>>
  assert.deepEqual(deletedNotes.map((row) => row.id), ['N001', 'N002', 'N003', 'N004'])
  assert.equal(deletedNotes[1].deleted, true)
  assert.equal(afterDelete.nextNote, 5)

  // Claim N003 -> status becomes 改中.
  const n003Row = frame.byId.get('notes')!.children.find((row) => row.dataset.note === 'N003')
  const claimBtn = n003Row!.descendants().find((el) => el.dataset.action === 'claim')
  assert.ok(claimBtn)
  claimBtn!.fire('click')
  await settle()

  const afterClaim = frame.changes[frame.changes.length - 1]
  const claimedNotes = afterClaim.notes as Array<Record<string, unknown>>
  assert.equal(claimedNotes[2].status, '改中')

  // Inject conflict on S01.status: merge throws, count shows 1, no edit sent.
  const base = structuredClone(FIXTURE_DOC)
  const outside = structuredClone(FIXTURE_DOC)
  const mine = structuredClone(FIXTURE_DOC)
  ;(outside.shots as Array<Record<string, unknown>>)[0].status = '驳回'
  ;(mine.shots as Array<Record<string, unknown>>)[0].status = '通过'

  const changesBeforeConflict = frame.changes.length
  const flushesBeforeConflict = frame.getFlushCount()
  assert.throws(() => frame.getMerge()!(base, outside, mine))
  assert.equal(frame.byId.get('conflicts')!.hidden, false)
  assert.equal(frame.byId.get('conflict-count')!.textContent, '1')
  assert.equal(frame.changes.length, changesBeforeConflict)
  assert.equal(frame.getFlushCount(), flushesBeforeConflict)

  // Resolve with outside -> conflict clears, one change + one flush sent.
  const useOutside = frame.byId.get('conflict-list')!.descendants().find((el) => el.dataset.choice === 'outside')
  assert.ok(useOutside)
  useOutside!.fire('click')
  await settle()

  assert.equal(frame.byId.get('conflicts')!.hidden, true)
  assert.equal(frame.byId.get('conflict-count')!.textContent, '0')
  assert.equal(frame.changes.length, changesBeforeConflict + 1)
  assert.equal(frame.getFlushCount(), flushesBeforeConflict + 1)
  const resolvedShots = frame.changes[frame.changes.length - 1].shots as Array<Record<string, unknown>>
  assert.equal(resolvedShots[0].status, '驳回')
})

// --- 4b. the frame's own chunk-by-chunk decode -------------------------------------------------

test('the frame reassembles a 14-chunk file and draws it as data:, chunk by chunk', async () => {
  const bytes = deterministicBytes(213066)
  const chunks: string[] = []
  for (let offset = 0; offset < bytes.length; offset += MEDIA_CHUNK_BYTES) {
    const end = Math.min(bytes.length, offset + MEDIA_CHUNK_BYTES)
    chunks.push(Buffer.from(bytes.subarray(offset, end)).toString('base64'))
  }
  assert.equal(chunks.length, 14, 'D3 measured 213066 bytes as 14 chunks of 16384')
  const digest = sha256Hex(bytes)

  const frame = loadEpisodeFrame(FIXTURE_DOC, (name, input) => {
    if (name === 'review.picture') {
      return { ok: true, reviewFolder: 'review', state: null, queue: [], noteDirs: [], warnings: [] }
    }
    if (name === 'media.meta') {
      return { ok: true, mime: 'image/png', bytes: bytes.length, chunkSize: MEDIA_CHUNK_BYTES, chunks: chunks.length, sha256: digest }
    }
    if (name === 'media.chunk') {
      const index = Number(input.index)
      const from = index * MEDIA_CHUNK_BYTES
      const size = Math.max(0, Math.min(MEDIA_CHUNK_BYTES, bytes.length - from))
      return { ok: true, index, total: chunks.length, bytes: size, base64: chunks[index] }
    }
    return { ok: false, error: { code: 'media-missing', message: 'unexpected request' } }
  })
  await settle()
  await settle()

  const row = frame.byId.get('notes')!.children.find((element) => element.dataset.note === 'N001')
  assert.ok(row, 'the N001 row should be drawn')
  const image = row!.descendants().find((element) => element.tagName === 'img')
  assert.ok(image, 'a note image is drawn from bytes, not from a path')
  const prefix = 'data:image/png;base64,'
  assert.ok(image!.src.startsWith(prefix), `a drawn image is a data: URL, got ${image!.src.slice(0, 32)}`)
  assert.equal(sha256Hex(Buffer.from(image!.src.slice(prefix.length), 'base64')), digest)

  // Every chunk is read on its own: the frame never joins the padded strings before atob (D3).
  const asked = frame.calls
    .filter((call) => call.name === 'media.chunk')
    .map((call) => Number(call.input.index))
  assert.ok(asked.length >= chunks.length, 'the three previewed notes read every chunk')
  assert.deepEqual(
    [...new Set(asked)].sort((left, right) => left - right),
    [...Array(chunks.length).keys()]
  )
})

test('a Shot clip becomes a blob: URL built from the decoded bytes, never a server URL', async () => {
  const bytes = deterministicBytes(4321)
  const doc: ReviewDocument = {
    ...structuredClone(FIXTURE_DOC),
    shots: [
      { id: 'S01', k0: 0, k1: 90, vo: 'Intro', status: 'none', clip: 'clips/S01.mp4' },
      { id: 'S02', k0: 90, k1: 180, vo: 'Middle', status: 'none' }
    ]
  }
  const frame = loadEpisodeFrame(doc, (name, input) => {
    if (name === 'review.picture') {
      return { ok: true, reviewFolder: 'review', state: null, queue: [], noteDirs: [], warnings: [] }
    }
    if (name === 'media.meta') {
      return { ok: true, mime: 'video/mp4', bytes: bytes.length, chunkSize: MEDIA_CHUNK_BYTES, chunks: 1, sha256: sha256Hex(bytes) }
    }
    if (name === 'media.chunk') {
      assert.equal(Number(input.index), 0)
      return { ok: true, index: 0, total: 1, bytes: bytes.length, base64: Buffer.from(bytes).toString('base64') }
    }
    return { ok: false, error: { code: 'media-missing', message: 'unexpected request' } }
  })
  await settle()

  const shotRow = frame.byId.get('shots')!.children.find((element) => element.dataset.shot === 'S01')
  assert.ok(shotRow, 'the S01 row should be drawn')
  assert.equal(shotRow!.children[0].getAttribute('aria-selected'), 'true', 'the first Shot is selected')

  // The selected Shot's own clip is read through the bridge and drawn where the frame goes; a
  // Shot with no clip keeps the grey plate instead of asking for bytes that are not there.
  assert.equal(frame.objectUrls.length, 1, 'one clip is one object URL')
  assert.equal(frame.objectUrls[0].type, 'video/mp4')
  assert.equal(frame.objectUrls[0].size, bytes.length)
  const video = frame.byId.get('preview-media')!.descendants().find((element) => element.tagName === 'video')
  assert.ok(video, 'the clip is drawn as a video')
  assert.ok(video!.src.startsWith('blob:'), `a clip draws from blob:, got ${video!.src}`)
})

test('a Rerender marks only the Shots its Notes touch, neighbours included when asked', async () => {
  const doc: ReviewDocument = {
    ...structuredClone(FIXTURE_DOC),
    notes: [{ id: 'N001', shot: 'S01', text: 'Too slow', status: '待改' }],
    nextNote: 2
  }
  const frame = loadEpisodeFrame(doc, (name, input) => {
    if (name === 'review.picture') {
      return { ok: true, reviewFolder: 'review', state: null, queue: [], noteDirs: [], warnings: [] }
    }
    if (name === 'review.rerender') {
      const plan = planRerender(input.document as ReviewDocument, {
        notes: input.notes as string[],
        neighbors: input.neighbors as boolean | number | undefined
      })
      const products = [...plan.affected, ...plan.untouched].map((shot) => ({
        shot,
        sha256: plan.affected.includes(shot) ? null : 'a'.repeat(64)
      }))
      return { ok: true, affected: plan.affected, untouched: plan.untouched, notes: plan.notes, products }
    }
    return { ok: false, error: { code: 'media-missing', message: 'stub' } }
  })
  await settle()

  frame.byId.get('rerender-plan')!.fire('click')
  await settle()

  const once = frame.changes[frame.changes.length - 1]
  const onceShots = once.shots as Array<Record<string, unknown>>
  // N001 sits on S01, so S01 alone is dirty; S02 and S03 keep every field they had.
  assert.equal(onceShots[0].rerender, true)
  assert.deepEqual(
    JSON.parse(JSON.stringify(onceShots.slice(1))),
    (FIXTURE_DOC.shots as Array<Record<string, unknown>>).slice(1)
  )
  assert.equal(frame.byId.get('rerender-note')!.textContent, '要重渲 1 个 · 不动 2 个')

  // The neighbours option widens the request to the Shot either side on the timeline.
  frame.byId.get('rerender-neighbors')!.checked = true
  frame.byId.get('rerender-plan')!.fire('click')
  await settle()

  const twice = frame.changes[frame.changes.length - 1]
  const twiceShots = twice.shots as Array<Record<string, unknown>>
  assert.equal(twiceShots[0].rerender, true)
  assert.equal(twiceShots[1].rerender, true)
  assert.equal(twiceShots[2].rerender, undefined, 'S03 is two Shots away from S01')
  assert.equal(frame.byId.get('rerender-note')!.textContent, '要重渲 2 个 · 不动 1 个')
})

test('a deleted note is a record: grey words, a 已删除 badge, and no button anywhere in the fold', async () => {
  const doc: ReviewDocument = {
    ...structuredClone(FIXTURE_DOC),
    notes: [
      { id: 'N001', shot: 'S01', text: '开场配音太快', status: '待改' },
      { id: 'N002', shot: 'S02', text: '字幕晚了一帧', status: '待改', deleted: true },
      { id: 'N003', shot: 'S03', text: '这一刀太硬', status: '待改', deleted: true }
    ],
    nextNote: 4
  }
  const frame = loadEpisodeFrame(doc)
  await settle()

  assert.equal(frame.byId.get('deleted-summary')!.textContent, '已删除 (2)')
  assert.equal(frame.byId.get('deleted-section')!.hidden, false)
  const rows = frame.byId.get('deleted-list')!.children
  assert.deepEqual(rows.map((row) => row.dataset.note), ['N002', 'N003'])
  for (const row of rows) {
    assert.ok(row.textContent.includes('已删除'), 'the row says what it is')
    // The whole point of the fold: a deleted note renders no control at all, so nothing on the
    // page can claim, rerender or delete it a second time.
    assert.deepEqual(
      row.descendants().filter((element) => element.tagName === 'button').map((element) => element.textContent),
      []
    )
  }
  assert.equal(frame.byId.get('ed-notes-count')!.textContent, '1 条')
})

test('the pills narrow both columns, and 全部 is the only state that offers the deleted fold', async () => {
  const doc: ReviewDocument = {
    ...structuredClone(FIXTURE_DOC),
    notes: [
      { id: 'N001', shot: 'S01', text: '开场配音太快', status: '待改' },
      { id: 'N002', shot: 'S02', text: '字幕晚了一帧', status: '改中' },
      { id: 'N003', shot: 'S03', text: '这一刀太硬', status: '驳回' },
      { id: 'N004', shot: 'S03', text: '已删掉的一条', status: '待改', deleted: true }
    ],
    nextNote: 5
  }
  const frame = loadEpisodeFrame(doc)
  await settle()

  const shotIds = () => frame.byId.get('shots')!.children.map((row) => row.dataset.shot)
  const noteIds = () => frame.byId.get('notes')!.children.map((row) => row.dataset.note)
  assert.deepEqual(shotIds(), ['S01', 'S02', 'S03'])
  assert.deepEqual(noteIds(), ['N001', 'N002', 'N003'])

  frame.byId.get('ed-filter-rejected')!.fire('click')
  await settle()
  assert.equal(frame.byId.get('ed-filter-rejected')!.getAttribute('aria-pressed'), 'true')
  assert.equal(frame.byId.get('ed-filter-all')!.getAttribute('aria-pressed'), 'false')
  assert.deepEqual(shotIds(), ['S03'], 'only the rejected Shot is listed')
  assert.deepEqual(noteIds(), ['N003'], 'only the rejected Note is listed')
  assert.equal(frame.byId.get('ed-count-rejected')!.textContent, '1')

  frame.byId.get('ed-filter-fixing')!.fire('click')
  await settle()
  assert.deepEqual(shotIds(), ['S02'])
  assert.deepEqual(noteIds(), ['N002'])

  frame.byId.get('ed-filter-all')!.fire('click')
  await settle()
  assert.deepEqual(shotIds(), ['S01', 'S02', 'S03'])
  assert.deepEqual(noteIds(), ['N001', 'N002', 'N003'])
})

test('the summary leads with a 通过率 and four counts, and nextNote is nowhere on screen', async () => {
  const doc: ReviewDocument = {
    ...structuredClone(FIXTURE_DOC),
    shots: [
      { id: 'S01', k0: 0, k1: 90, vo: '开场', status: 'none' },
      { id: 'S02', k0: 90, k1: 180, vo: '手部', status: 'none' },
      { id: 'S03', k0: 180, k1: 270, vo: '片尾', status: 'none' },
      { id: 'S04', k0: 270, k1: 360, vo: '封面', status: 'none' }
    ],
    // S01 has nothing open on it, so a quarter of the Episode has passed.
    notes: [
      { id: 'N001', shot: 'S02', text: '字幕晚了一帧', status: '改中' },
      { id: 'N002', shot: 'S03', text: '这一刀太硬', status: '驳回' },
      { id: 'N003', shot: 'S04', text: '音乐结束太早', status: '待改' }
    ],
    nextNote: 4
  }
  const frame = loadEpisodeFrame(doc)
  await settle()

  assert.equal(frame.byId.get('ed-rate')!.textContent, '25%')
  assert.equal(frame.byId.get('ed-count-pending')!.textContent, '1')
  assert.equal(frame.byId.get('ed-count-fixing')!.textContent, '1')
  assert.equal(frame.byId.get('ed-count-rejected')!.textContent, '1')
  assert.equal(frame.byId.get('ed-count-passed')!.textContent, '1')

  // The old summary line was `3 shots · 4 notes · nextNote 5`; a debug counter is not a reading.
  for (const id of ['editor-phase', 'ed-shots-count', 'ed-notes-count', 'preview-caption']) {
    assert.equal(/nextNote/.test(frame.byId.get(id)!.textContent), false, `#${id} must not print nextNote`)
  }
})

// --- 5. parity between episode.js mergeReview and src/merge.ts ---------------------------------

test('in-frame merge matches src/merge.ts across five three-way scenarios', async () => {
  const frame = loadEpisodeFrame(FIXTURE_DOC)
  await settle()
  const frameMerge = frame.globalMerge()

  const base: MergeDocument = structuredClone(FIXTURE_DOC)
  const cases: Array<{ name: string; outside: MergeDocument; mine: MergeDocument }> = [
    {
      name: 'field conflict on shot status',
      outside: (() => {
        const doc = structuredClone(base)
        ;(doc.shots as Array<Record<string, unknown>>)[0].status = '驳回'
        return doc
      })(),
      mine: (() => {
        const doc = structuredClone(base)
        ;(doc.shots as Array<Record<string, unknown>>)[0].status = '通过'
        return doc
      })()
    },
    {
      name: 'note deleted outside vs edited mine',
      outside: (() => {
        const doc = structuredClone(base)
        doc.notes = (doc.notes as Array<Record<string, JsonValue>>).filter((row) => row.id !== 'N002')
        return doc
      })(),
      mine: (() => {
        const doc = structuredClone(base)
        ;(doc.notes as Array<Record<string, unknown>>)[1].text = 'Mine edit'
        return doc
      })()
    },
    {
      name: 'new ids added on both sides',
      outside: (() => {
        const doc = structuredClone(base)
        ;(doc.notes as Array<Record<string, unknown>>).push({ id: 'N004', shot: 'S01', text: 'Outside note', status: '待改' })
        doc.nextNote = 5
        return doc
      })(),
      mine: (() => {
        const doc = structuredClone(base)
        ;(doc.shots as Array<Record<string, unknown>>).push({ id: 'S04', k0: 270, k1: 330, vo: 'Bonus', status: 'none' })
        return doc
      })()
    },
    {
      name: 'top-level scalar conflict keeps mine',
      outside: (() => {
        const doc = structuredClone(base)
        doc.fps = 24
        return doc
      })(),
      mine: (() => {
        const doc = structuredClone(base)
        doc.fps = 60
        return doc
      })()
    },
    {
      name: 'schemaVersion bump takes max',
      outside: (() => {
        const doc = structuredClone(base)
        doc.schemaVersion = 2
        return doc
      })(),
      mine: (() => {
        const doc = structuredClone(base)
        ;(doc.shots as Array<Record<string, unknown>>)[1].vo = 'Updated middle'
        return doc
      })()
    }
  ]

  for (const scenario of cases) {
    const expected = mergeDocuments(base, scenario.outside, scenario.mine)
    const actual = frameMerge(base, scenario.outside, scenario.mine)
    // The frame runs in its own realm, so its objects carry that realm's prototypes; a document is
    // JSON, so comparing it as JSON is what both sides mean by parity.
    assert.deepEqual(
      JSON.parse(JSON.stringify(actual.document)) as MergeDocument,
      expected.document,
      `${scenario.name}: document parity`
    )
    assert.deepEqual(
      Array.from(
        actual.conflicts,
        (entry) => mergeConflictKey(entry as { table: 'shots' | 'notes'; id: string; field: string })
      ),
      expected.conflicts.map((entry) => mergeConflictKey(entry)),
      `${scenario.name}: conflict keys parity`
    )
  }
})

// --- 6. Rerender plan and untouched hashes -----------------------------------------------------

test('planRerender expands neighbors along k0 order and rerenderShots preserves untouched hashes', () => {
  withTempDir((dir) => {
    mkdirSync(join(dir, 'clips'), { recursive: true })
    writeFileSync(join(dir, 'clips', 'S01.mp4'), deterministicBytes(120))
    writeFileSync(join(dir, 'clips', 'S02.mp4'), deterministicBytes(140))
    writeFileSync(join(dir, 'clips', 'S03.mp4'), deterministicBytes(160))

    const doc: ReviewDocument = {
      shots: [
        { id: 'S03', k0: 180, k1: 270, clip: 'clips/S03.mp4' },
        { id: 'S01', k0: 0, k1: 90, clip: 'clips/S01.mp4' },
        { id: 'S02', k0: 90, k1: 180, clip: 'clips/S02.mp4' }
      ],
      notes: [
        { id: 'N001', shot: 'S02', text: 'fix middle' },
        { id: 'N002', shot: 'S01', text: 'deleted', deleted: true }
      ]
    }

    const solo = planRerender(doc)
    assert.deepEqual(solo.affected, ['S02'])
    assert.deepEqual(solo.untouched, ['S01', 'S03'])
    assert.deepEqual(solo.notes, ['N001'])

    const expanded = planRerender(doc, { neighbors: 1 })
    assert.deepEqual(expanded.affected, ['S01', 'S02', 'S03'])
    assert.deepEqual(expanded.untouched, [])

    const scope: MediaScope = { root: dir, reviewFolder: 'review' }
    const before = rerenderShots(scope, doc)
    assert.equal(before.ok, true)
    if (!before.ok) return

    // Simulate rerendering only the affected Shot S02.
    writeFileSync(join(dir, 'clips', 'S02.mp4'), deterministicBytes(200))
    const after = rerenderShots(scope, doc)
    assert.equal(after.ok, true)
    if (!after.ok) return

    const hashOf = (answer: typeof before, shot: string) =>
      answer.products.find((entry) => entry.shot === shot)?.sha256
    assert.equal(hashOf(before, 'S02'), null)
    assert.equal(hashOf(after, 'S02'), null)
    assert.ok(hashOf(before, 'S01'))
    assert.equal(hashOf(after, 'S01'), hashOf(before, 'S01'))
    assert.equal(hashOf(after, 'S03'), hashOf(before, 'S03'))
  })
})

// --- 7. Legacy review folder compatibility (read-only) -----------------------------------------

test('readReviewFolder reads legacy folder read-only, prefers annotated image, and warns on bad queue line', () => {
  withTempDir((dir) => {
    const reviewDir = join(dir, 'review')
    const n1 = join(reviewDir, 'notes', 'N001')
    const n2 = join(reviewDir, 'notes', 'N002')
    mkdirSync(n1, { recursive: true })
    mkdirSync(n2, { recursive: true })

    const statePath = join(reviewDir, 'state.json')
    const queuePath = join(reviewDir, 'queue.jsonl')
    const originalPath = join(n1, 'original.png')
    const annotatedPath = join(n1, 'annotated.png')

    const originalBytes = deterministicBytes(40)
    const annotatedBytes = deterministicBytes(55)
    writeFileSync(
      statePath,
      JSON.stringify({
        shots: [{ id: 'S01' }, { id: 'S02' }],
        notes: [
          { id: 'N001', shot: 'S01', status: '待改' },
          { id: 'N002', shot: 'S02', status: '改中' }
        ],
        nextNote: 3
      })
    )
    writeFileSync(queuePath, '{"id":"N001"}\nnot-json\n{"id":"N001"}\n{"id":"N002"}\n')
    writeFileSync(originalPath, originalBytes)
    writeFileSync(annotatedPath, annotatedBytes)

    const tracked = [statePath, queuePath, originalPath, annotatedPath]
    const before = tracked.map((file) => ({ file, bytes: readFileSync(file), mtimeMs: statSync(file).mtimeMs }))

    const scope: MediaScope = { root: dir, reviewFolder: 'review' }
    const picture = readReviewFolder(scope)
    assert.equal(picture.ok, true)
    if (!picture.ok) return

    assert.equal(picture.state?.notes.length, 2)
    assert.deepEqual(picture.queue, ['N001', 'N002'])
    assert.deepEqual(picture.noteDirs, [
      { id: 'N001', images: 2 },
      { id: 'N002', images: 0 }
    ])
    assert.equal(picture.warnings.length, 1)
    assert.ok(picture.warnings[0].includes('line 2'))

    const meta = planMedia(scope, { kind: 'note', id: 'N001' })
    assert.equal(meta.ok, true)
    if (!meta.ok) return
    assert.equal(meta.sha256, sha256Hex(annotatedBytes))

    for (const snap of before) {
      assert.deepEqual(readFileSync(snap.file), snap.bytes)
      assert.equal(statSync(snap.file).mtimeMs, snap.mtimeMs)
    }
  })
})
