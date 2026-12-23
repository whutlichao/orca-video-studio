// What the Settings Tab's Preset card reads (Item 94): the Preset this build ships, scanned from
// its own folder and reported with the counts its files actually declare. Nothing is cached: a
// Preset edited by hand answers differently on the next read, and a broken one says what broke
// instead of claiming a validation nobody performed.
//
// This module reads files and decides nothing. The thresholds a Gate compares with stay in the
// Preset's `gates/` document (src/acceptance.ts parses that one), and the red lines a person may
// relax stay in `redLines[]` (src/hooks.ts owns their switches). Here we only count them.
import { existsSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'

/**
 * One Preset as the console draws it. `validated` is a conclusion this module reached by reading
 * every file the Preset names; `issues` is the list that made it false, one line each, in reading
 * order — a card that says 「校验通过」 has to have looked, and one that says otherwise has to say
 * what it found.
 */
export type PresetAnswer = {
  id: string
  name: string
  version: string
  validated: boolean
  issues: string[]
  /** Machine Gates the `gates/` documents declare between them (A1–A6 today). */
  gates: number
  /** Templates its `templates` map names and the folder holds. */
  templates: number
  /** Red lines the Preset declares for its own project, each with a switch (Spec §4.7.1). */
  rules: number
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function filledString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null
}

/** A file the Preset names, resolved against its own folder and read as JSON. */
function readJsonFile(
  presetDir: string,
  relative: string
): { ok: true; value: unknown } | { ok: false; issue: string } {
  const path = resolve(presetDir, relative)
  if (!existsSync(path)) return { ok: false, issue: `${relative} is named by the Preset but is not there` }
  try {
    return { ok: true, value: JSON.parse(readFileSync(path, 'utf8')) as unknown }
  } catch (error) {
    return { ok: false, issue: `${relative} is not JSON: ${String(error)}` }
  }
}

/** How many entries a `gates` file declares, so 「6 个机器门禁」 counts the file and not a guess. */
function gateCountOf(presetDir: string, relative: string, issues: string[]): number {
  const read = readJsonFile(presetDir, relative)
  if (!read.ok) {
    issues.push(read.issue)
    return 0
  }
  if (!isObject(read.value) || !Array.isArray(read.value['gates'])) {
    issues.push(`${relative} declares no gates[] array`)
    return 0
  }
  return read.value['gates'].length
}

/**
 * How many templates the Preset names and the folder holds. A name with no file behind it is an
 * issue rather than a silent zero: a person clicking 「用模板」 would find nothing.
 */
function templateCountOf(presetDir: string, map: unknown, issues: string[]): number {
  if (map === undefined) return 0
  if (!isObject(map)) {
    issues.push('templates is not an object of name → path')
    return 0
  }
  let count = 0
  for (const [name, relative] of Object.entries(map)) {
    const path = filledString(relative)
    if (path === null) {
      issues.push(`templates.${name} names no file`)
      continue
    }
    if (!existsSync(resolve(presetDir, path))) {
      issues.push(`templates.${name} → ${path} is not there`)
      continue
    }
    count += 1
  }
  return count
}

/**
 * Reads one Preset folder. `null` means there is no Preset to report — the folder or its
 * `preset.json` is missing — which is a different fact from 「a Preset that failed validation」,
 * so the console can keep its empty card instead of drawing a broken one.
 */
export function readPreset(presetDir: string): PresetAnswer | null {
  if (!existsSync(join(presetDir, 'preset.json'))) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(join(presetDir, 'preset.json'), 'utf8')) as unknown
  } catch {
    return null
  }
  if (!isObject(parsed)) return null

  const id = filledString(parsed['id'])
  const name = filledString(parsed['name'])
  const version = filledString(parsed['version'])
  if (id === null || version === null) return null

  const issues: string[] = []
  const gates: string[] = Array.isArray(parsed['gates']) ? parsed['gates'].filter((one): one is string => typeof one === 'string' && one.trim() !== '') : []
  if (gates.length === 0) issues.push('preset.json names no gates file, so nothing can be judged')
  let gatesCount = 0
  for (const relative of gates) gatesCount += gateCountOf(presetDir, relative, issues)

  const templates = templateCountOf(presetDir, parsed['templates'], issues)

  const theme = filledString(parsed['theme'])
  if (theme === null) issues.push('preset.json names no theme file')
  else if (!existsSync(resolve(presetDir, theme))) issues.push(`${theme} is named by the Preset but is not there`)

  const redLines = parsed['redLines']
  const rules = Array.isArray(redLines) ? redLines.length : 0
  if (redLines !== undefined && !Array.isArray(redLines)) issues.push('redLines is not an array')

  return {
    id,
    name: name ?? id,
    version,
    validated: issues.length === 0,
    issues,
    gates: gatesCount,
    templates,
    rules
  }
}

/** Whether a folder really is a folder: one `readPreset` argument a caller can check cheaply. */
export function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}
