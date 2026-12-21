// Worker-side deep module for the native Review Desk (Spec §4.9.1, M2-2, ADR-0007).
// Pure Node: never touches the DOM, never writes to the Episode or review folder, and never returns
// a filesystem path to the frame. Media travels as chunked base64 (each chunk independently padded),
// the legacy review folder is read tolerantly, and Rerender computes the affected Shot slice and
// untouched artifact hashes without writing any file.
import type { JsonValue } from 'orca'
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { extname, resolve, sep } from 'node:path'

export const MEDIA_CHUNK_BYTES = 16384

export type ReviewDocument = { [key: string]: JsonValue }

/** Which media file a frame asks for: a Note's annotated image, or a Shot's clip path. */
export type MediaTarget =
  | { kind: 'note'; id: string }
  | { kind: 'shot'; id: string; clip: string }

export type MediaErrorCode =
  | 'review-root-missing'
  | 'media-path-escaped'
  | 'media-missing'
  | 'media-unreadable'
  | 'media-chunk-out-of-range'

export type MediaRefusal = { ok: false; error: { code: MediaErrorCode; message: string } }
/** Byte count, chunking and sha256 only — never a path. */
export type MediaPlan = { mime: string; bytes: number; chunkSize: number; chunks: number; sha256: string }
export type MediaMetaAnswer = ({ ok: true } & MediaPlan) | MediaRefusal
export type MediaChunkAnswer =
  | { ok: true; index: number; total: number; bytes: number; base64: string }
  | MediaRefusal

/** `root` is the workspace root; `reviewFolder` is the workspace-relative review directory. */
export type MediaScope = { root: string | null; reviewFolder: string | null }

export type ReviewPicture =
  | {
      ok: true
      reviewFolder: string | null
      state: {
        shots: string[]
        notes: { id: string; shot: string | null; status: string | null }[]
        nextNote: number | null
      } | null
      queue: string[]
      noteDirs: { id: string; images: number }[]
      warnings: string[]
    }
  | MediaRefusal

export type RerenderPlan = {
  affected: string[]
  untouched: string[]
  notes: string[]
}

export type RerenderAnswer =
  | {
      ok: true
      affected: string[]
      untouched: string[]
      notes: string[]
      products: { shot: string; sha256: string | null }[]
    }
  | MediaRefusal

const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp'])

const MIME_BY_EXTENSION: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp'
}

function compareIds(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function refusal(code: MediaErrorCode, message: string): MediaRefusal {
  return { ok: false, error: { code, message } }
}

function sha256Hex(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function isEscapingPath(raw: string): boolean {
  if (raw.includes('\0') || raw.includes('\\')) return true
  if (raw.startsWith('/')) return true
  if (/^[A-Za-z]:/.test(raw) || raw.includes(':')) return true
  const segments = raw.split('/')
  return segments.some((segment) => segment === '..')
}

function resolveInsideRoot(root: string, relative: string): string | null {
  if (isEscapingPath(relative)) return null
  const base = resolve(root)
  const target = resolve(base, relative)
  if (target !== base && !target.startsWith(base + sep)) return null
  return target
}

function isSafeSegment(value: string): boolean {
  if (value.trim() === '') return false
  if (value.includes('/') || value.includes('\\') || value.includes(':') || value.includes('\0')) return false
  return value !== '.' && value !== '..'
}

function chooseNoteImage(dir: string): string | null {
  let entries: string[]
  try {
    entries = readdirSync(dir)
  } catch {
    return null
  }
  const images = entries
    .filter((name) => {
      if (!IMAGE_EXTENSIONS.has(extname(name).toLowerCase())) return false
      try {
        return statSync(resolve(dir, name)).isFile()
      } catch {
        return false
      }
    })
    .sort(compareIds)
  if (images.length === 0) return null
  const annotated = images.find((name) => name.toLowerCase().includes('annot'))
  if (annotated !== undefined) return resolve(dir, annotated)
  const original = images.find((name) => name.toLowerCase().includes('original'))
  if (original !== undefined) return resolve(dir, original)
  return resolve(dir, images[0])
}

type ResolvedMedia = { ok: true; file: string; mime: string } | MediaRefusal

function resolveMediaTarget(scope: MediaScope, target: MediaTarget): ResolvedMedia {
  if (scope.root === null || scope.root.trim() === '') {
    return refusal('review-root-missing', 'No workspace root is available for media requests.')
  }

  if (target.kind === 'shot') {
    if (typeof target.clip !== 'string' || target.clip.trim() === '') {
      return refusal('media-missing', 'Shot has no clip configured.')
    }
    const resolved = resolveInsideRoot(scope.root, target.clip)
    if (resolved === null) {
      return refusal('media-path-escaped', 'Clip path must stay inside the workspace.')
    }
    const ext = extname(resolved).toLowerCase()
    const mime = MIME_BY_EXTENSION[ext]
    if (mime === undefined) {
      return refusal('media-unreadable', 'Unsupported media file extension.')
    }
    if (!existsSync(resolved)) {
      return refusal('media-missing', 'Media file does not exist.')
    }
    try {
      if (!statSync(resolved).isFile()) {
        return refusal('media-unreadable', 'Media target is not a regular file.')
      }
    } catch {
      return refusal('media-unreadable', 'Could not inspect media file.')
    }
    return { ok: true, file: resolved, mime }
  }

  if (scope.reviewFolder === null || scope.reviewFolder.trim() === '') {
    return refusal('review-root-missing', 'Document does not declare a review folder.')
  }
  const reviewDir = resolveInsideRoot(scope.root, scope.reviewFolder)
  if (reviewDir === null) {
    return refusal('media-path-escaped', 'Review folder must stay inside the workspace.')
  }
  if (typeof target.id !== 'string' || !isSafeSegment(target.id)) {
    return refusal('media-path-escaped', 'Note identifier is not a safe folder name.')
  }
  const noteDir = resolveInsideRoot(scope.root, `${scope.reviewFolder}/notes/${target.id}`)
  if (noteDir === null) {
    return refusal('media-path-escaped', 'Note media folder escapes the workspace.')
  }
  if (!existsSync(noteDir)) {
    return refusal('media-missing', 'Note media folder does not exist.')
  }
  const image = chooseNoteImage(noteDir)
  if (image === null) {
    return refusal('media-missing', 'Note folder contains no supported image.')
  }
  const ext = extname(image).toLowerCase()
  const mime = MIME_BY_EXTENSION[ext]
  if (mime === undefined) {
    return refusal('media-unreadable', 'Unsupported image extension.')
  }
  return { ok: true, file: image, mime }
}

function readMediaBytes(resolved: Extract<ResolvedMedia, { ok: true }>): { ok: true; bytes: Buffer; mime: string } | MediaRefusal {
  let bytes: Buffer
  try {
    bytes = readFileSync(resolved.file)
  } catch {
    return refusal('media-unreadable', 'Could not read media bytes.')
  }
  if (bytes.length === 0) {
    return refusal('media-unreadable', 'Media file is empty.')
  }
  return { ok: true, bytes, mime: resolved.mime }
}

export function planMedia(scope: MediaScope, target: MediaTarget): MediaMetaAnswer {
  const resolved = resolveMediaTarget(scope, target)
  if (!resolved.ok) return resolved
  const loaded = readMediaBytes(resolved)
  if (!loaded.ok) return loaded
  const chunks = Math.max(1, Math.ceil(loaded.bytes.length / MEDIA_CHUNK_BYTES))
  return {
    ok: true,
    mime: loaded.mime,
    bytes: loaded.bytes.length,
    chunkSize: MEDIA_CHUNK_BYTES,
    chunks,
    sha256: sha256Hex(loaded.bytes)
  }
}

export function readMediaChunk(scope: MediaScope, target: MediaTarget, index: number): MediaChunkAnswer {
  const resolved = resolveMediaTarget(scope, target)
  if (!resolved.ok) return resolved
  const loaded = readMediaBytes(resolved)
  if (!loaded.ok) return loaded
  const total = Math.max(1, Math.ceil(loaded.bytes.length / MEDIA_CHUNK_BYTES))
  if (!Number.isInteger(index) || index < 0 || index >= total) {
    return refusal('media-chunk-out-of-range', 'Requested media chunk index is out of range.')
  }
  const start = index * MEDIA_CHUNK_BYTES
  const end = Math.min(loaded.bytes.length, start + MEDIA_CHUNK_BYTES)
  const slice = loaded.bytes.subarray(start, end)
  return {
    ok: true,
    index,
    total,
    bytes: slice.length,
    base64: Buffer.from(slice).toString('base64')
  }
}

/**
 * Reads the legacy Review Desk folder without writing anything. Tolerates corrupt `state.json` and
 * malformed `queue.jsonl` lines by recording human-readable warnings instead of throwing.
 */
export function readReviewFolder(scope: MediaScope): ReviewPicture {
  if (scope.root === null || scope.root.trim() === '') {
    return refusal('review-root-missing', 'No workspace root is available for review folder access.')
  }
  if (scope.reviewFolder === null || scope.reviewFolder.trim() === '') {
    return refusal('review-root-missing', 'Document does not declare a review folder.')
  }
  const reviewDir = resolveInsideRoot(scope.root, scope.reviewFolder)
  if (reviewDir === null) {
    return refusal('media-path-escaped', 'Review folder must stay inside the workspace.')
  }
  if (!existsSync(reviewDir)) {
    return {
      ok: true,
      reviewFolder: scope.reviewFolder,
      state: null,
      queue: [],
      noteDirs: [],
      warnings: ['no such folder']
    }
  }

  const warnings: string[] = []
  let state: Extract<ReviewPicture, { ok: true }>['state'] = null

  const statePath = resolve(reviewDir, 'state.json')
  if (existsSync(statePath)) {
    try {
      const parsed: unknown = JSON.parse(readFileSync(statePath, 'utf8'))
      if (!isObject(parsed)) {
        warnings.push('state.json is not a JSON object.')
      } else {
        const shots: string[] = []
        if (Array.isArray(parsed.shots)) {
          for (const [index, row] of parsed.shots.entries()) {
            if (isObject(row) && typeof row.id === 'string' && row.id !== '') {
              shots.push(row.id)
            } else if (typeof row === 'string' && row !== '') {
              shots.push(row)
            } else {
              warnings.push(`state.json shots[${index}] is missing a string id.`)
            }
          }
        }
        const notes: { id: string; shot: string | null; status: string | null }[] = []
        if (Array.isArray(parsed.notes)) {
          for (const [index, row] of parsed.notes.entries()) {
            if (isObject(row) && typeof row.id === 'string' && row.id !== '') {
              notes.push({
                id: row.id,
                shot: typeof row.shot === 'string' ? row.shot : null,
                status: typeof row.status === 'string' ? row.status : null
              })
            } else {
              warnings.push(`state.json notes[${index}] is missing a string id.`)
            }
          }
        }
        const nextNote =
          typeof parsed.nextNote === 'number' && Number.isFinite(parsed.nextNote) ? parsed.nextNote : null
        state = { shots, notes, nextNote }
      }
    } catch {
      warnings.push('state.json could not be parsed as JSON.')
    }
  }

  const queue: string[] = []
  const seenQueue = new Set<string>()
  const queuePath = resolve(reviewDir, 'queue.jsonl')
  if (existsSync(queuePath)) {
    try {
      const lines = readFileSync(queuePath, 'utf8').split(/\r?\n/)
      for (const [index, line] of lines.entries()) {
        if (line.trim() === '') continue
        try {
          const parsed: unknown = JSON.parse(line)
          if (isObject(parsed) && typeof parsed.id === 'string' && parsed.id !== '') {
            if (!seenQueue.has(parsed.id)) {
              seenQueue.add(parsed.id)
              queue.push(parsed.id)
            }
          } else {
            warnings.push(`queue.jsonl line ${index + 1} is missing a string id.`)
          }
        } catch {
          warnings.push(`queue.jsonl line ${index + 1} is not valid JSON.`)
        }
      }
    } catch {
      warnings.push('queue.jsonl could not be read.')
    }
  }

  const noteDirs: { id: string; images: number }[] = []
  const notesRoot = resolve(reviewDir, 'notes')
  if (existsSync(notesRoot)) {
    try {
      const names = readdirSync(notesRoot).sort(compareIds)
      for (const name of names) {
        const entryPath = resolve(notesRoot, name)
        let isDir = false
        try {
          isDir = statSync(entryPath).isDirectory()
        } catch {
          continue
        }
        if (!isDir) continue
        let images = 0
        try {
          for (const file of readdirSync(entryPath)) {
            if (!IMAGE_EXTENSIONS.has(extname(file).toLowerCase())) continue
            try {
              if (statSync(resolve(entryPath, file)).isFile()) images += 1
            } catch {
              // ignore unreadable entry
            }
          }
        } catch {
          warnings.push(`notes/${name} could not be listed.`)
        }
        noteDirs.push({ id: name, images })
      }
    } catch {
      warnings.push('notes folder could not be listed.')
    }
  }

  return {
    ok: true,
    reviewFolder: scope.reviewFolder,
    state,
    queue,
    noteDirs,
    warnings
  }
}

type ShotRow = { id: string; k0: number; clip: string | null }
type NoteRow = { id: string; shot: string | null; deleted: boolean }

function readShots(document: ReviewDocument): ShotRow[] {
  const raw = document.shots
  if (!Array.isArray(raw)) return []
  const rows: ShotRow[] = []
  const seen = new Set<string>()
  for (const entry of raw) {
    if (!isObject(entry) || typeof entry.id !== 'string' || entry.id === '') continue
    if (seen.has(entry.id)) continue
    seen.add(entry.id)
    const k0 = typeof entry.k0 === 'number' && Number.isFinite(entry.k0) ? entry.k0 : Number.POSITIVE_INFINITY
    const clip = typeof entry.clip === 'string' && entry.clip.trim() !== '' ? entry.clip : null
    rows.push({ id: entry.id, k0, clip })
  }
  rows.sort((left, right) => {
    if (left.k0 !== right.k0) return left.k0 - right.k0
    return compareIds(left.id, right.id)
  })
  return rows
}

function readNotes(document: ReviewDocument): NoteRow[] {
  const raw = document.notes
  if (!Array.isArray(raw)) return []
  const rows: NoteRow[] = []
  for (const entry of raw) {
    if (!isObject(entry) || typeof entry.id !== 'string' || entry.id === '') continue
    rows.push({
      id: entry.id,
      shot: typeof entry.shot === 'string' && entry.shot !== '' ? entry.shot : null,
      deleted: entry.deleted === true
    })
  }
  return rows
}

function neighborRadius(value: number | boolean | undefined): number {
  if (value === true) return 1
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return Math.floor(value)
  return 0
}

/**
 * Computes which Shots a set of Notes requires rerendering, optionally expanding by `neighbors`
 * along the `k0` timeline order. Pure function: no I/O.
 */
export function planRerender(
  document: ReviewDocument,
  options?: { notes?: string[]; neighbors?: number | boolean }
): RerenderPlan {
  const orderedShots = readShots(document)
  const shotIndexById = new Map<string, number>()
  for (const [index, shot] of orderedShots.entries()) shotIndexById.set(shot.id, index)

  const allNotes = readNotes(document)
  const noteById = new Map<string, NoteRow>()
  for (const note of allNotes) noteById.set(note.id, note)

  const selectedIds = new Set<string>()
  if (options?.notes !== undefined) {
    for (const id of options.notes) {
      if (noteById.has(id)) selectedIds.add(id)
    }
  } else {
    for (const note of allNotes) {
      if (!note.deleted) selectedIds.add(note.id)
    }
  }

  const affectedIndices = new Set<number>()
  for (const id of selectedIds) {
    const note = noteById.get(id)
    if (note === undefined || note.shot === null) continue
    const index = shotIndexById.get(note.shot)
    if (index !== undefined) affectedIndices.add(index)
  }

  const radius = neighborRadius(options?.neighbors)
  if (radius > 0 && orderedShots.length > 0) {
    const seeds = [...affectedIndices]
    for (const index of seeds) {
      const start = Math.max(0, index - radius)
      const end = Math.min(orderedShots.length - 1, index + radius)
      for (let cursor = start; cursor <= end; cursor += 1) affectedIndices.add(cursor)
    }
  }

  const affected: string[] = []
  const untouched: string[] = []
  for (const [index, shot] of orderedShots.entries()) {
    if (affectedIndices.has(index)) affected.push(shot.id)
    else untouched.push(shot.id)
  }

  affected.sort(compareIds)
  untouched.sort(compareIds)
  const notes = [...selectedIds].sort(compareIds)
  return { affected, untouched, notes }
}

function hashShotClip(root: string, clip: string | null): string | null {
  if (clip === null) return null
  const resolved = resolveInsideRoot(root, clip)
  if (resolved === null || !existsSync(resolved)) return null
  try {
    if (!statSync(resolved).isFile()) return null
    return sha256Hex(readFileSync(resolved))
  } catch {
    return null
  }
}

/**
 * Returns the Rerender plan along with the current sha256 hash of every untouched Shot's clip
 * (null for affected Shots or missing clips). Never writes any file.
 */
export function rerenderShots(
  scope: MediaScope,
  document: ReviewDocument,
  options?: { notes?: string[]; neighbors?: number | boolean }
): RerenderAnswer {
  if (scope.root === null || scope.root.trim() === '') {
    return refusal('review-root-missing', 'No workspace root is available for rerender hashing.')
  }
  const plan = planRerender(document, options)
  const affectedSet = new Set(plan.affected)
  const shots = readShots(document)
  const clipById = new Map<string, string | null>()
  for (const shot of shots) clipById.set(shot.id, shot.clip)

  const allShotIds = [...plan.affected, ...plan.untouched].sort(compareIds)
  const products = allShotIds.map((shot) => ({
    shot,
    sha256: affectedSet.has(shot) ? null : hashShotClip(scope.root as string, clipById.get(shot) ?? null)
  }))

  return {
    ok: true,
    affected: plan.affected,
    untouched: plan.untouched,
    notes: plan.notes,
    products
  }
}
