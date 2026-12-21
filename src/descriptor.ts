// The Episode Descriptor is the only seam between an Episode and everything outside it (ADR-0003,
// Spec §4.1): these three requests are the whole way in and out. Hidden behind them: which file
// names count as a descriptor, how `schemaVersion` is checked and refused, how `paths.*` are kept
// inside the Episode folder, the byte-stable form a write produces, and the backup a migration
// leaves behind. Callers never learn a second file name, a path rewrite or a schema rule.
//
// `schemaVersion: 1` is an evolving `1.x` shape while M0-M3 run: fields may only be added, and the
// contract is frozen as a stable external promise once the M1-M3 trials are done (Spec §4.1.1, the
// version discipline on Issue #2). Until then nothing outside this plugin may rely on it.
import type { JsonValue } from 'orca'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path'

/** The one name a descriptor is written under; every other spelling is read-only (ADR-0003). */
const DESCRIPTOR_FILE = 'episode.video.json'
/** The retired extension ADR-0003 keeps readable and never writes: `.chaoai.json` only. */
const ALIAS_SUFFIX = '.chaoai.json'
/** The `schemaVersion` this build reads and writes (Spec §4.1.2). */
const SCHEMA_VERSION = 1
/** Where the version a refusal quotes comes from: the manifest this worker ships in. */
const MANIFEST = new URL('../orca-plugin.json', import.meta.url)
/** `slug` is kebab-case: the one string in a descriptor other code may treat as an id. */
const KEBAB_CASE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const REQUIRED_PATHS = ['script', 'shots', 'deliveries'] as const
/**
 * `paths.review` is optional and defaults to `review/` (Spec §4.1.1). This module neither writes
 * nor invents that field: the readers that need the default (the Review Desk, from M1) resolve it,
 * so a descriptor never grows a field nobody asked for.
 */
const OPTIONAL_PATHS = ['timeline', 'assets', 'review'] as const

export type JsonObject = { [key: string]: JsonValue }

/** Everything a read or a write may refuse with; all kebab-case, none naming an owner (ADR-0002). */
export type DescriptorErrorCode =
  | 'descriptor-missing'
  | 'descriptor-invalid'
  | 'descriptor-version-missing'
  | 'descriptor-too-new'
  | 'path-escape'

type NotAPathEscape = Exclude<DescriptorErrorCode, 'path-escape'>

/**
 * A refusal is one of two shapes, so the two names the spec gives cannot drift apart: a broken
 * relative-path discipline always carries both `kind` and `code` of `path-escape` (Spec §4.1.1),
 * and every other refusal carries the spec's `error.code` alone (Spec §4.1.2).
 */
export type DescriptorRefusal =
  | { code: 'path-escape'; kind: 'path-escape'; message: string; path: string }
  | { code: NotAPathEscape; message: string }

/** Something the caller should show but that did not stop the read. */
export type DescriptorNotice = {
  /**
   * `deprecated-extension` is Spec §4.1.2's 「已弃用的扩展名」: the file came from a `.chaoai.json`
   * alias, so it is read-only. `descriptor-version-missing` is the undeclared-version warning, and
   * the other two say an alias is still sitting beside the file that now answers.
   */
  code: 'deprecated-extension' | 'descriptor-version-missing' | 'alias-present' | 'already-canonical'
  message: string
}

export type DescriptorReadAnswer =
  | {
      ok: true
      /** The absolute path of the file that answered; only ever an alias when nothing else exists. */
      file: string
      /** True when it came from a `.chaoai.json` alias: read-only, and marked deprecated. */
      deprecated: boolean
      descriptor: JsonObject
      notices: DescriptorNotice[]
      bytes: number
      /** sha256 of the file as read, so a caller can tell a canonical file from a hand edit. */
      sha256: string
    }
  | { ok: false; error: DescriptorRefusal }

export type DescriptorWriteAnswer =
  | { ok: true; file: string; created: boolean; bytes: number; sha256: string }
  | { ok: false; error: DescriptorRefusal }

export type DescriptorMigrateAnswer =
  | {
      ok: true
      file: string
      /** False when there was nothing left to do: a second call changes no byte and adds no backup. */
      migrated: boolean
      /** The copy left behind, or null when nothing was copied. */
      backup: string | null
      /** Every old name this descriptor has carried, the alias just migrated included. */
      aliases: string[]
      sha256: string
      notices: DescriptorNotice[]
    }
  | { ok: false; error: DescriptorRefusal }

type Validated =
  | { ok: true; descriptor: JsonObject; unversioned: boolean }
  | { ok: false; error: DescriptorRefusal }

type Located =
  | { ok: true; file: string; deprecated: boolean }
  | { ok: false; error: DescriptorRefusal }

function refusal(code: NotAPathEscape, message: string): DescriptorRefusal {
  return { code, message }
}

function isObject(value: JsonValue | undefined): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isScalar(value: JsonValue): boolean {
  return value === null || ['string', 'number', 'boolean'].includes(typeof value)
}

function isNonEmptyString(value: JsonValue | undefined): boolean {
  return typeof value === 'string' && value.trim() !== ''
}

/** Code-unit order, so the bytes a write produces never depend on the machine's language. */
function compareNames(a: string, b: string): number {
  if (a === b) return 0
  return a < b ? -1 : 1
}

function within(candidate: string, base: string): boolean {
  return candidate === base || candidate.startsWith(`${base}${sep}`)
}

function realPathOrUndefined(path: string): string | undefined {
  try {
    return realpathSync(path)
  } catch {
    return undefined
  }
}

/** The deepest part of `path` that exists, because only that can be asked what it really is. */
function existingAncestor(path: string): string {
  let current = path
  while (!existsSync(current) && dirname(current) !== current) current = dirname(current)
  return current
}

/**
 * Spec §4.1.1's relative-path discipline, which is also the first gate of red line H2: no absolute
 * path, no `..`, and after resolution — links included, when the target exists — still inside the
 * Episode folder. It refuses rather than rewriting, so nobody learns a silently moved file.
 */
function pathEscapeRefusal(directory: string, key: string, value: string): DescriptorRefusal | undefined {
  const escape = (why: string): DescriptorRefusal => ({
    code: 'path-escape',
    kind: 'path-escape',
    path: key,
    message: `paths.${key} is ${JSON.stringify(value)} (${why}). An Episode path must stay inside the Episode folder.`
  })

  if (isAbsolute(value)) return escape('an absolute path')
  const resolved = resolve(directory, value)
  if (!within(resolved, directory)) return escape('a path that climbs out with ..')

  const realDirectory = realPathOrUndefined(directory)
  const realTarget = realPathOrUndefined(existingAncestor(resolved))
  if (realDirectory !== undefined && realTarget !== undefined && !within(realTarget, realDirectory)) {
    return escape('a link that leads out of the Episode folder')
  }
  return undefined
}

/**
 * Keys in the order Spec §4.1.1 lists them, so two descriptors with the same content are the same
 * bytes however a person or another tool ordered them. Maps (`stages`, `settings`) and anything a
 * later `1.x` field adds are sorted, which keeps a write byte-stable without a hand-kept list.
 */
const FIELD_ORDER: Record<string, readonly string[]> = {
  '': ['schemaVersion', 'slug', 'title', 'preset', 'paths', 'stages', 'settings', 'aliases', 'adoptedFrom'],
  preset: ['id', 'version'],
  paths: ['script', 'shots', 'timeline', 'assets', 'review', 'deliveries'],
  adoptedFrom: ['path', 'at']
}

function keyPath(where: string, key: string): string {
  return where === '' ? key : `${where}.${key}`
}

function orderedKeys(object: JsonObject, where: string): string[] {
  const known = (FIELD_ORDER[where] ?? []).filter((key) => Object.hasOwn(object, key))
  const rest = Object.keys(object)
    .filter((key) => !known.includes(key))
    .sort(compareNames)
  return [...known, ...rest]
}

function render(value: JsonValue, where: string, depth: number): string {
  const pad = '  '.repeat(depth)
  const inner = '  '.repeat(depth + 1)
  if (Array.isArray(value)) {
    if (value.length === 0) return '[]'
    const items = value.map((item) => inner + render(item, where, depth + 1))
    return `[\n${items.join(',\n')}\n${pad}]`
  }
  if (isObject(value)) {
    const keys = orderedKeys(value, where)
    if (keys.length === 0) return '{}'
    const fields = keys.map(
      (key) => `${inner}${JSON.stringify(key)}: ${render(value[key], keyPath(where, key), depth + 1)}`
    )
    return `{\n${fields.join(',\n')}\n${pad}}`
  }
  return JSON.stringify(value)
}

/** The bytes a write produces: the only form a read reports, and the same bytes every time. */
function canonicalText(descriptor: JsonObject): string {
  return `${render(descriptor, '', 0)}\n`
}

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

function byteLength(text: string): number {
  return new TextEncoder().encode(text).length
}

function readFileSyncOrUndefined(file: string): string | undefined {
  try {
    return readFileSync(file, 'utf8')
  } catch {
    return undefined
  }
}

/** Reads and parses one descriptor file, naming `label` rather than leaking a second file name. */
function readJsonFile(
  file: string,
  label: string
): { ok: true; text: string; value: JsonValue } | { ok: false; error: DescriptorRefusal } {
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch {
    return { ok: false, error: refusal('descriptor-missing', `${label} could not be read.`) }
  }
  try {
    return { ok: true, text, value: JSON.parse(text) }
  } catch {
    return { ok: false, error: refusal('descriptor-invalid', `${label} is not JSON.`) }
  }
}

let buildVersion: string | undefined

/** The version this build is, so `descriptor-too-new` can name the plugin a person is running. */
function pluginVersion(): string {
  buildVersion ??= readPluginVersion()
  return buildVersion
}

function readPluginVersion(): string {
  try {
    const manifest: JsonValue = JSON.parse(readFileSync(MANIFEST, 'utf8'))
    const version = isObject(manifest) ? manifest.version : undefined
    return typeof version === 'string' ? version : 'unknown'
  } catch {
    return 'unknown'
  }
}

/**
 * Spec §4.1.2: a `> 1` descriptor is refused with `descriptor-too-new` and a line that says which
 * plugin would read it. This build cannot know that version's number, so the line names the one the
 * person has and tells them to move up to the version that writes what they opened.
 */
function tooNewMessage(found: number): string {
  const build = pluginVersion()
  const running = build === 'unknown' ? 'this build of Orca Video Studio' : `Orca Video Studio ${build}`
  return `${DESCRIPTOR_FILE} declares schemaVersion ${found}, which ${running} cannot read: it reads schemaVersion ${SCHEMA_VERSION}. Update Orca Video Studio to a version that reads schemaVersion ${found}, then reopen this Episode.`
}

/**
 * Spec §4.1.2's version table: `1` reads and writes, `> 1` is refused, and an absent version is
 * undeclared — a read reports it as 0 with a warning, while a write refuses, because only
 * `descriptor.migrate` may declare a shape. An explicit 0 is that undeclared state read back.
 */
function validateVersion(value: JsonObject): { unversioned: boolean; refusal?: DescriptorRefusal } {
  const version = value.schemaVersion
  if (typeof version === 'number' && Number.isInteger(version) && version > SCHEMA_VERSION) {
    return { unversioned: false, refusal: refusal('descriptor-too-new', tooNewMessage(version)) }
  }
  const unversioned = version === undefined || version === 0
  if (!unversioned && version !== SCHEMA_VERSION) {
    return { unversioned: false, refusal: refusal('descriptor-invalid', `schemaVersion must be ${SCHEMA_VERSION}.`) }
  }
  return { unversioned }
}

function validateIdentity(value: JsonObject): DescriptorRefusal | undefined {
  if (typeof value.slug !== 'string' || !KEBAB_CASE.test(value.slug)) {
    return refusal('descriptor-invalid', 'slug must be a non-empty kebab-case string.')
  }
  if (!isNonEmptyString(value.title)) return refusal('descriptor-invalid', 'title must be a non-empty string.')
  return undefined
}

function validatePreset(value: JsonValue | undefined): DescriptorRefusal | undefined {
  if (!isObject(value)) return refusal('descriptor-invalid', 'preset must be an object with id and version.')
  for (const key of ['id', 'version'] as const) {
    if (!isNonEmptyString(value[key])) {
      return refusal('descriptor-invalid', `preset.${key} must be a non-empty string.`)
    }
  }
  return undefined
}

function validatePaths(value: JsonValue | undefined, directory: string): DescriptorRefusal | undefined {
  if (!isObject(value)) return refusal('descriptor-invalid', 'paths must be an object.')
  for (const key of REQUIRED_PATHS) {
    if (!Object.hasOwn(value, key)) return refusal('descriptor-invalid', `paths.${key} is required.`)
  }
  for (const key of [...REQUIRED_PATHS, ...OPTIONAL_PATHS]) {
    const entry = value[key]
    if (entry === undefined) continue
    if (typeof entry !== 'string' || entry.trim() === '') {
      return refusal('descriptor-invalid', `paths.${key} must be a non-empty string.`)
    }
    const escape = pathEscapeRefusal(directory, key, entry)
    if (escape !== undefined) return escape
  }
  return undefined
}

function validateStages(value: JsonValue | undefined): DescriptorRefusal | undefined {
  if (!isObject(value)) return refusal('descriptor-invalid', 'stages must be a map of Stage records.')
  // Only the map's shape is this milestone's business; the seven states are M1's (Spec §4.2).
  for (const [name, record] of Object.entries(value)) {
    if (!isObject(record)) return refusal('descriptor-invalid', `stages.${name} must be a Stage record object.`)
  }
  return undefined
}

function validateOptionals(value: JsonObject): DescriptorRefusal | undefined {
  const settings = value.settings
  if (settings !== undefined) {
    if (!isObject(settings)) return refusal('descriptor-invalid', 'settings must be a map of scalars.')
    for (const [key, setting] of Object.entries(settings)) {
      if (!isScalar(setting)) return refusal('descriptor-invalid', `settings.${key} must be a scalar.`)
    }
  }

  const aliases = value.aliases
  if (aliases !== undefined) {
    if (!Array.isArray(aliases) || aliases.some((alias) => typeof alias !== 'string')) {
      return refusal('descriptor-invalid', 'aliases must be a list of file names.')
    }
  }

  const adoptedFrom = value.adoptedFrom
  if (adoptedFrom !== undefined) {
    if (!isObject(adoptedFrom)) return refusal('descriptor-invalid', 'adoptedFrom must be an object.')
    for (const key of ['path', 'at'] as const) {
      if (!isNonEmptyString(adoptedFrom[key])) {
        return refusal('descriptor-invalid', `adoptedFrom.${key} must be a non-empty string.`)
      }
    }
  }
  return undefined
}

/** Every field Spec §4.1.1 requires, in the shape it requires, plus the `1.x` additions it allows. */
function validateDescriptor(value: JsonValue, directory: string): Validated {
  if (!isObject(value)) return { ok: false, error: refusal('descriptor-invalid', 'A descriptor is a JSON object.') }

  const version = validateVersion(value)
  if (version.refusal !== undefined) return { ok: false, error: version.refusal }

  for (const problem of [
    validateIdentity(value),
    validatePreset(value.preset),
    validatePaths(value.paths, directory),
    validateStages(value.stages),
    validateOptionals(value)
  ]) {
    if (problem !== undefined) return { ok: false, error: problem }
  }

  return { ok: true, descriptor: value, unversioned: version.unversioned }
}

function episodeDirectory(dir: string): { ok: true; directory: string } | { ok: false; error: DescriptorRefusal } {
  if (typeof dir !== 'string' || dir.trim() === '') {
    return { ok: false, error: refusal('descriptor-invalid', 'An Episode directory is required.') }
  }
  return { ok: true, directory: resolve(dir) }
}

/** The alias name an Episode still carries, or undefined when it has none. */
function aliasName(directory: string): string | undefined {
  let entries: string[]
  try {
    entries = readdirSync(directory)
  } catch {
    return undefined
  }
  return entries.filter((name) => name.endsWith(ALIAS_SUFFIX)).sort(compareNames)[0]
}

/**
 * Spec §4.1.1 and §4.1.2: `episode.video.json` answers when it exists, and a `.chaoai.json` alias
 * answers after it. Which of the two spoke is part of the answer, because one of them is retired.
 */
function locateDescriptor(directory: string): Located {
  const canonical = join(directory, DESCRIPTOR_FILE)
  if (existsSync(canonical)) return { ok: true, file: canonical, deprecated: false }

  const alias = aliasName(directory)
  if (alias !== undefined) return { ok: true, file: join(directory, alias), deprecated: true }

  return {
    ok: false,
    error: refusal('descriptor-missing', `No ${DESCRIPTOR_FILE} in ${directory}, and no ${ALIAS_SUFFIX} alias either.`)
  }
}

/** Reads the Episode in `dir` through its descriptor, and says which file answered. */
export function readEpisode(dir: string): DescriptorReadAnswer {
  const located = episodeDirectory(dir)
  if (!located.ok) return located

  const found = locateDescriptor(located.directory)
  if (!found.ok) return found

  const content = readJsonFile(found.file, basename(found.file))
  if (!content.ok) return content

  const checked = validateDescriptor(content.value, located.directory)
  if (!checked.ok) return checked

  const notices: DescriptorNotice[] = []
  let descriptor = checked.descriptor
  if (found.deprecated) {
    notices.push({
      code: 'deprecated-extension',
      message: `${ALIAS_SUFFIX} is a deprecated file extension: ${found.file} is read-only. Migrate it to ${DESCRIPTOR_FILE} to keep working on this Episode.`
    })
  } else {
    // Spec §4.1.2 rule 3: an alias beside a canonical file is history, and only earns a warning.
    const alias = aliasName(located.directory)
    if (alias !== undefined) {
      notices.push({
        code: 'alias-present',
        message: `${alias} is still here. ${DESCRIPTOR_FILE} answers; the alias is kept as history and is never written again.`
      })
    }
  }
  if (checked.unversioned) {
    descriptor = { ...descriptor, schemaVersion: 0 }
    notices.push({
      code: 'descriptor-version-missing',
      message: `${DESCRIPTOR_FILE} declares no schemaVersion, so it was read as schemaVersion 0. Migrate it before writing.`
    })
  }

  return {
    ok: true,
    file: found.file,
    deprecated: found.deprecated,
    descriptor,
    notices,
    bytes: byteLength(content.text),
    sha256: sha256(content.text)
  }
}

/** Writes the Episode in `dir` a canonical `episode.video.json`: never an alias, never in place. */
export function writeEpisode(dir: string, descriptor: JsonValue): DescriptorWriteAnswer {
  const located = episodeDirectory(dir)
  if (!located.ok) return located

  const checked = validateDescriptor(descriptor, located.directory)
  if (!checked.ok) return checked
  if (checked.unversioned) {
    return {
      ok: false,
      error: refusal(
        'descriptor-version-missing',
        `${DESCRIPTOR_FILE} declares no schemaVersion, so this build would be guessing at its shape. Migrate it first (descriptor.migrate), then write.`
      )
    }
  }

  const file = join(located.directory, DESCRIPTOR_FILE)
  const text = canonicalText(checked.descriptor)
  const existed = readFileSyncOrUndefined(file) !== undefined
  try {
    writeFileSync(file, text)
  } catch {
    return {
      ok: false,
      error: refusal('descriptor-invalid', `${DESCRIPTOR_FILE} could not be written in ${located.directory}.`)
    }
  }

  return { ok: true, file, created: !existed, bytes: byteLength(text), sha256: sha256(text) }
}

function aliasesOf(descriptor: JsonObject): string[] {
  const aliases = descriptor.aliases
  return Array.isArray(aliases) ? aliases.filter((alias): alias is string => typeof alias === 'string') : []
}

/** The aliases a file on disk records, for the answers that leave it alone. */
function aliasesIn(text: string): string[] {
  try {
    const parsed: JsonValue = JSON.parse(text)
    return isObject(parsed) ? aliasesOf(parsed) : []
  } catch {
    return []
  }
}

/** An answer for a migrate that had nothing left to do: same bytes, no copy, one notice. */
function untouched(file: string, text: string, notice: DescriptorNotice): DescriptorMigrateAnswer {
  return {
    ok: true,
    file,
    migrated: false,
    backup: null,
    aliases: aliasesIn(text),
    sha256: sha256(text),
    notices: [notice]
  }
}

/**
 * Spec §4.1.2's backup-style migration: copy the alias to `<name>.bak-<ISO8601>`, then write
 * `episode.video.json` with the old name recorded in `aliases`, and leave the original alone. It is
 * an explicit request, never a side effect of a read, and calling it twice changes nothing.
 */
export function migrateEpisode(dir: string): DescriptorMigrateAnswer {
  const located = episodeDirectory(dir)
  if (!located.ok) return located
  const { directory } = located
  const canonical = join(directory, DESCRIPTOR_FILE)
  const alias = aliasName(directory)

  if (alias === undefined) {
    const text = readFileSyncOrUndefined(canonical)
    if (text === undefined) {
      return {
        ok: false,
        error: refusal('descriptor-missing', `No ${DESCRIPTOR_FILE} and no ${ALIAS_SUFFIX} alias in ${directory}.`)
      }
    }
    return untouched(canonical, text, {
      code: 'already-canonical',
      message: `Nothing to migrate: ${DESCRIPTOR_FILE} is the only descriptor here.`
    })
  }

  const already = readFileSyncOrUndefined(canonical)
  if (already !== undefined) {
    return untouched(canonical, already, {
      code: 'alias-present',
      message: `${alias} is still here and ${DESCRIPTOR_FILE} already exists, so nothing was migrated again. Delete the alias by hand when it is no longer useful.`
    })
  }

  const legacy = readJsonFile(join(directory, alias), alias)
  if (!legacy.ok) return legacy
  // A legacy file too new to read is not "migrated": its shape is one this build cannot judge.
  const checked = validateDescriptor(legacy.value, directory)
  if (!checked.ok) return checked

  const aliases = [...new Set([...aliasesOf(checked.descriptor), alias])]
  const next: JsonObject = { ...checked.descriptor, schemaVersion: SCHEMA_VERSION, aliases }
  const text = canonicalText(next)
  const backup = join(directory, `${alias}.bak-${new Date().toISOString()}`)
  try {
    copyFileSync(join(directory, alias), backup)
  } catch {
    return { ok: false, error: refusal('descriptor-invalid', `${alias} could not be copied to ${backup}.`) }
  }
  try {
    writeFileSync(canonical, text)
  } catch {
    return {
      ok: false,
      error: refusal('descriptor-invalid', `${DESCRIPTOR_FILE} could not be written in ${directory}.`)
    }
  }

  return { ok: true, file: canonical, migrated: true, backup, aliases, sha256: sha256(text), notices: [] }
}
