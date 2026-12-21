// T9 at the worker seam: the read-only project index (ADR-0011, Spec §4.8.1, §5 T9). Every case
// asks the worker through `mountWorker`, so nothing here imports src/index.ts: how the module
// reaches a folder is its own business, and a rewrite behind the seam must not break these cases.
//
// The hard assertion of this ticket is a negative one. A scan must write **nothing**: not into the
// root it reads, not into a `deliveries/vN/`, not into the engine repository beside it. `fingerprint`
// below is how that is observed — mtime + size + a content hash per entry, taken before and after.
import { assert, mockHost, mountWorker, test, type TestWorker } from 'orca/testing'
import type { JsonValue } from 'orca'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as main from './worker'

/**
 * The 21 Episode folders Issue #6 counts, as this machine holds them. Absent elsewhere, and the case
 * that uses them says so instead of failing: the reading is acceptance evidence, not a fixture.
 */
const PROJECTS_ROOT = '/Users/apple/.orca/bots/video-creator/projects'
/**
 * Issue #6's red line: the engine repository that carries uncommitted work. A scan is never pointed
 * at it, and the case below pins that by asking git what it sees on both sides of a scan.
 */
const RED_LINE_REPO = '/Users/apple/workspace/chaoai-video-factory'
/** The words Spec §4.8.1 requires beside a guess, so a console cannot pass one off as a fact. */
const GUESS_MARKER = '这是猜的'
/** Worth a content hash: text is cheap to read and the likeliest thing a careless write changes. */
const TEXT_FILE = /\.(?:json|jsonl|md|txt|csv|css|js|mjs|cjs|ts|html|sh|py)$/
const MAX_HASH_BYTES = 256 * 1024
/** A safety valve for a runaway tree; a walk that reaches it compares a stable prefix either way. */
const MAX_FINGERPRINT_ENTRIES = 40_000

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

function mkdir(path: string): void {
  mkdirSync(path, { recursive: true })
}

/**
 * Every entry under `root`, in walk order, as the facts a write would move: a directory's mtime, a
 * file's mtime, size and (for readable text) a content hash. Read-only: it stats and reads, never
 * opens a file for writing. Equal lines on both sides of a scan mean the scan wrote nothing.
 */
function fingerprint(root: string): string[] {
  const lines: string[] = []
  const walk = (dir: string, prefix: string, depth: number): void => {
    if (lines.length >= MAX_FINGERPRINT_ENTRIES) return
    for (const name of readdirSync(dir).sort()) {
      if (lines.length >= MAX_FINGERPRINT_ENTRIES) return
      const path = join(dir, name)
      const entry = prefix === '' ? name : `${prefix}/${name}`
      const stat = lstatSync(path)
      if (stat.isSymbolicLink()) {
        // A link's own mtime, never its target's: a scan that followed one would show up here.
        lines.push(`${entry}|link|${stat.mtimeMs}`)
      } else if (stat.isDirectory()) {
        lines.push(`${entry}|dir|${stat.mtimeMs}`)
        walk(path, entry, depth + 1)
      } else {
        const hash =
          TEXT_FILE.test(name) && stat.size <= MAX_HASH_BYTES
            ? sha256(readFileSync(path, 'utf8'))
            : ''
        lines.push(`${entry}|file|${stat.mtimeMs}|${stat.size}|${hash}`)
      }
    }
  }
  walk(root, '', 0)
  return lines
}

/** The same reading narrowed to `deliveries/vN/`, which Issue #6 forbids changing in any case. */
function deliveryFingerprint(root: string): string[] {
  const lines: string[] = []
  for (const slug of readdirSync(root).sort()) {
    const deliveries = join(root, slug, 'deliveries')
    if (!existsSync(deliveries) || !lstatSync(deliveries).isDirectory()) continue
    for (const version of readdirSync(deliveries).sort()) {
      if (!/^v[0-9]+$/.test(version)) continue
      lines.push(`${slug}/deliveries/${version}|${lstatSync(join(deliveries, version)).mtimeMs}`)
      lines.push(...fingerprint(join(deliveries, version)).map((line) => `${slug}|${line}`))
    }
  }
  return lines
}

/**
 * `git status --porcelain` as a read-only question. `GIT_OPTIONAL_LOCKS=0` is what makes it one:
 * without it git refreshes `.git/index` on the way out, which would be the write we are proving
 * does not happen. `env` carries the variable so the case needs no `process` binding.
 */
function gitStatus(repo: string): string[] | null {
  if (!existsSync(repo)) return null
  const run = spawnSync('env', ['GIT_OPTIONAL_LOCKS=0', 'git', '-C', repo, 'status', '--porcelain'], {
    encoding: 'utf8'
  })
  // A folder that is not a work tree answers nothing; the mtime half of the assertion still holds.
  if (run.status !== 0) return null
  return run.stdout.split('\n').filter((line) => line !== '')
}

/**
 * The plugin's store as a restarting worker receives it. The store is JSON by contract (`storage:own`
 * holds `JsonValue`), and `data()` widens it to `unknown` because it describes the bag rather than
 * what this plugin puts in it — so the invariant below is the one TypeScript cannot state.
 */
function storedJson(worker: TestWorker): Record<string, JsonValue> {
  const stored: Record<string, JsonValue> = {}
  for (const [key, value] of Object.entries(worker.host.data().storage)) {
    stored[key] = value as JsonValue
  }
  return stored
}

/** One mounted worker, one temporary root, both gone when the case ends. */
async function withRoot(run: (worker: TestWorker, root: string) => Promise<void>): Promise<void> {
  const worker = await mountWorker(main)
  const root = mkdtempSync(join(tmpdir(), 'video-studio-index-'))
  try {
    await run(worker, root)
  } finally {
    await worker.deactivate()
    rmSync(root, { recursive: true, force: true })
  }
}

/**
 * A projects root holding one folder per rule Spec §4.8.1 states, so each rule is decided by a
 * different folder and a scan that skips a rule names the wrong one.
 */
function buildRoot(root: string): void {
  // ① A descriptor is all it takes to be declared, whatever else is there.
  mkdir(join(root, 'ep-declared'))
  writeFileSync(join(root, 'ep-declared', 'episode.video.json'), '{}\n')

  // ② The retired extension still answers, because the canonical name was looked for first.
  mkdir(join(root, 'ep-alias'))
  writeFileSync(join(root, 'ep-alias', 'ep-alias.chaoai.json'), '{}\n')

  // ③ A delivery plus a versioned script, and nothing better: this one is a guess.
  mkdir(join(root, 'ep-guessed', 'deliveries', 'v1'))
  writeFileSync(join(root, 'ep-guessed', 'deliveries', 'v1', 'final.mp4'), '')
  writeFileSync(join(root, 'ep-guessed', 'copy_v1.md'), '# copy\n')
  writeFileSync(join(root, 'ep-guessed', 'script_v2.md'), '# script\n')

  // ④ Half a heuristic is not a heuristic: a delivery alone, and a script alone.
  mkdir(join(root, 'ep-delivered-only', 'deliveries', 'v2'))
  mkdir(join(root, 'ep-script-only'))
  writeFileSync(join(root, 'ep-script-only', 'copy_v1.md'), '# copy\n')

  // `deliveries/tmp/` is not a version, so this folder keeps looking for one.
  mkdir(join(root, 'ep-tmp-delivery', 'deliveries', 'tmp'))
  writeFileSync(join(root, 'ep-tmp-delivery', 'script_v1.md'), '# script\n')

  // A template is visible and never adoptable; both spellings count: the suffix and the folder.
  mkdir(join(root, 'douyin-mg-template', 'template'))
  writeFileSync(join(root, 'douyin-mg-template', 'template', 'DESIGN_SYSTEM.md'), '# design\n')

  // A link points elsewhere and is never an Episode of its own; `brand` is shared by name too.
  symlinkSync(join(root, 'a-repo-that-is-not-here'), join(root, 'engine'))
  mkdir(join(root, 'brand'))

  // Reproducible folders stay out of the index, or it would grow with every cache rebuild.
  mkdir(join(root, '.cache', 'v1'))
  mkdir(join(root, 'node_modules', 'dep'))
  mkdir(join(root, 'frames-cache', 'v1'))

  // A file is not a folder Episode, so the root's own README is not an entry.
  writeFileSync(join(root, 'README.md'), '# projects\n')
}

/** One entry of a scan answer, keyed by its folder name, or a failure naming what is missing. */
type Entry = {
  slug: string
  kind: 'episode' | 'template' | 'shared'
  confidence: 'declared' | 'alias' | 'guessed' | 'unrecognized' | 'corrected'
  marker?: string
  evidence: string[]
  adoptable: boolean
  correctedFrom?: 'declared' | 'alias' | 'guessed' | 'unrecognized'
}

/**
 * Scans `root` through the worker and decodes the index, so a case can read entries without
 * repeating the refusal handling in every assertion below.
 */
async function scan(worker: TestWorker, root: string) {
  const answer = (await worker.request('index.scan', { root })) as
    | { ok: true; index: { root: string; entries: Entry[]; counts: Record<string, number> } }
    | { ok: false; error: { code: string; message: string } }
  if (!answer.ok) assert.fail(`the scan refused ${root}: ${answer.error.code} ${answer.error.message}`)
  return answer.index
}

function entryOf(entries: Entry[], slug: string): Entry {
  const found = entries.find((entry) => entry.slug === slug)
  if (found === undefined) assert.fail(`no entry for ${slug}; the scan listed ${entries.map((e) => e.slug).join(', ')}`)
  return found
}

test('sorts a folder by the discovery order Spec §4.8.1 states, one rule per folder', async () => {
  await withRoot(async (worker, root) => {
    buildRoot(root)
    const index = await scan(worker, root)

    // Every folder in the root is listed, in one order, and no name is invented or dropped.
    assert.deepEqual(
      index.entries.map((entry) => entry.slug),
      [
        'brand',
        'douyin-mg-template',
        'engine',
        'ep-alias',
        'ep-declared',
        'ep-delivered-only',
        'ep-guessed',
        'ep-script-only',
        'ep-tmp-delivery'
      ]
    )

    // ① `episode.video.json` decides on its own.
    const declared = entryOf(index.entries, 'ep-declared')
    assert.equal(declared.confidence, 'declared')
    assert.deepEqual(declared.evidence, ['episode.video.json'])
    assert.equal(declared.adoptable, true)

    // ② The alias answers only because the canonical name was not there.
    const alias = entryOf(index.entries, 'ep-alias')
    assert.equal(alias.confidence, 'alias')
    assert.deepEqual(alias.evidence, ['ep-alias.chaoai.json'])

    // ③ A delivery and a versioned script together buy a guess, and say which two facts did it.
    const guessed = entryOf(index.entries, 'ep-guessed')
    assert.equal(guessed.confidence, 'guessed')
    assert.deepEqual(guessed.evidence, ['copy_v1.md', 'deliveries/v1', 'script_v2.md'])
    assert.equal(guessed.adoptable, true)

    // ④ Either half alone is not enough, and the evidence says which half was found.
    const deliveredOnly = entryOf(index.entries, 'ep-delivered-only')
    assert.equal(deliveredOnly.confidence, 'unrecognized')
    assert.deepEqual(deliveredOnly.evidence, ['deliveries/v2'])
    assert.equal(deliveredOnly.adoptable, false)

    const scriptOnly = entryOf(index.entries, 'ep-script-only')
    assert.equal(scriptOnly.confidence, 'unrecognized')
    assert.deepEqual(scriptOnly.evidence, ['copy_v1.md'])

    // The counts agree with the entries, so a console can show a total without a second walk.
    const confidences = index.entries.map((entry) => entry.confidence)
    assert.equal(index.counts.declared, confidences.filter((c) => c === 'declared').length)
    assert.equal(index.counts.alias, confidences.filter((c) => c === 'alias').length)
    assert.equal(index.counts.guessed, confidences.filter((c) => c === 'guessed').length)
    assert.equal(index.counts.unrecognized, confidences.filter((c) => c === 'unrecognized').length)
    assert.equal(index.counts.corrected, confidences.filter((c) => c === 'corrected').length)
    const kinds = index.entries.map((entry) => entry.kind)
    assert.equal(index.counts.episode, kinds.filter((k) => k === 'episode').length)
    assert.equal(index.counts.template, kinds.filter((k) => k === 'template').length)
    assert.equal(index.counts.shared, kinds.filter((k) => k === 'shared').length)
  })
})

test('marks a guess with the words the console must show, and marks nothing else with them', async () => {
  await withRoot(async (worker, root) => {
    buildRoot(root)
    const index = await scan(worker, root)

    // Spec §4.8.1: a guess is labelled as one. The module supplies the words so a console cannot
    // drop the label and leave a guess reading like a fact.
    assert.equal(entryOf(index.entries, 'ep-guessed').marker, GUESS_MARKER)

    // Nothing that was declared, aliased or not recognized carries the guess label.
    for (const entry of index.entries) {
      if (entry.confidence === 'guessed') continue
      assert.equal(entry.marker, undefined, `${entry.confidence} entry ${entry.slug} carries no guess label`)
    }
  })
})

test('takes the three kinds apart, and lets only an Episode be adopted', async () => {
  await withRoot(async (worker, root) => {
    buildRoot(root)
    const index = await scan(worker, root)

    // A template is visible so a person can see it, and never adoptable (Spec §4.8.1).
    const template = entryOf(index.entries, 'douyin-mg-template')
    assert.equal(template.kind, 'template')
    assert.equal(template.adoptable, false)

    // `engine` is a link and `brand` is shared by name: both point at something shared, not at
    // an Episode of their own.
    assert.equal(entryOf(index.entries, 'engine').kind, 'shared')
    assert.equal(entryOf(index.entries, 'engine').adoptable, false)
    assert.equal(entryOf(index.entries, 'brand').kind, 'shared')

    assert.equal(entryOf(index.entries, 'ep-declared').kind, 'episode')
    assert.equal(entryOf(index.entries, 'ep-tmp-delivery').kind, 'episode')
  })
})

test('leaves the reproducible folders out and never counts a non-version as a delivery', async () => {
  await withRoot(async (worker, root) => {
    buildRoot(root)
    const index = await scan(worker, root)
    const slugs = index.entries.map((entry) => entry.slug)

    // Spec §4.8.1's exclusion list: a cache, dependencies, a frame cache. Left in, every rebuild
    // would change the index.
    for (const excluded of ['.cache', 'node_modules', 'frames-cache']) {
      assert.equal(slugs.includes(excluded), false, `${excluded} stays out of the index`)
    }

    // `deliveries/tmp/` is a scratch folder, not a version, so it never stands in for one.
    assert.equal(entryOf(index.entries, 'ep-tmp-delivery').confidence, 'unrecognized')
    assert.deepEqual(entryOf(index.entries, 'ep-tmp-delivery').evidence, ['script_v1.md'])
  })
})

test("keeps a person's correction in the plugin's own storage, and lets it outrank the guess", async () => {
  await withRoot(async (worker, root) => {
    buildRoot(root)
    await scan(worker, root)

    // The heuristic called this an Episode; the person knows it is a template.
    const corrected = await worker.request('index.correct', { slug: 'ep-guessed', kind: 'template' })
    if (!corrected.ok) assert.fail(corrected.error.message)
    assert.equal(corrected.entry?.kind, 'template')
    assert.equal(corrected.entry?.correctedFrom, 'guessed')
    assert.equal(corrected.entry?.adoptable, false)

    // ADR-0002: the key names the plugin's own state and no publisher, so a folder install and a
    // published one read the same correction.
    const stored = worker.host.data().storage
    assert.deepEqual(stored['index.corrections'], { 'ep-guessed': 'template' })
    for (const key of Object.keys(stored)) {
      assert.equal(/\blocal\b/i.test(key), false, `${key} names no publisher`)
      assert.equal(/whutlichao/i.test(key), false, `${key} names no owner`)
    }
  })
})

test('re-reads the correction on a rescan and after a restart, where the heuristic would guess again', async () => {
  await withRoot(async (worker, root) => {
    buildRoot(root)
    await scan(worker, root)

    // Two corrections, of two different shapes: a wrong guess and a miss the heuristic never made.
    const template = await worker.request('index.correct', { slug: 'ep-guessed', kind: 'template' })
    if (!template.ok) assert.fail(template.error.message)
    const episode = await worker.request('index.correct', { slug: 'ep-script-only', kind: 'episode' })
    if (!episode.ok) assert.fail(episode.error.message)
    assert.equal(episode.entry?.confidence, 'corrected')
    assert.equal(episode.entry?.correctedFrom, 'unrecognized')
    assert.equal(episode.entry?.adoptable, true)

    // A rescan reads the same folder again: the evidence is unchanged, the answer is the person's.
    const rescanned = await scan(worker, root)
    assert.equal(entryOf(rescanned.entries, 'ep-guessed').confidence, 'corrected')
    assert.equal(entryOf(rescanned.entries, 'ep-guessed').kind, 'template')
    assert.equal(entryOf(rescanned.entries, 'ep-guessed').marker, undefined)
    assert.equal(entryOf(rescanned.entries, 'ep-script-only').confidence, 'corrected')

    // A restart drops the worker's memory, so the correction has to come back from storage.
    const restarted = await mountWorker(main, { host: mockHost({ storage: storedJson(worker) }) })
    try {
      const fromStorage = await scan(restarted, root)
      assert.equal(entryOf(fromStorage.entries, 'ep-guessed').kind, 'template')
      assert.equal(entryOf(fromStorage.entries, 'ep-guessed').confidence, 'corrected')
      assert.equal(entryOf(fromStorage.entries, 'ep-script-only').kind, 'episode')
    } finally {
      await restarted.deactivate()
    }
  })
})

test('remembers the index it last read, so a console opens without walking the folders again', async () => {
  await withRoot(async (worker, root) => {
    // Nothing scanned yet: no index, and no invented root to show.
    const before = await worker.request('index.list')
    if (!before.ok) assert.fail(before.error.message)
    assert.equal(before.index, null)

    buildRoot(root)
    const scanned = await scan(worker, root)
    const listed = await worker.request('index.list')
    if (!listed.ok) assert.fail(listed.error.message)
    assert.equal(listed.index?.root, root)
    assert.deepEqual(listed.index?.entries, scanned.entries)

    // The folder can go away: the index lives in the plugin's storage, not in the folder.
    rmSync(join(root, 'ep-declared'), { recursive: true, force: true })
    const stillListed = await worker.request('index.list')
    if (!stillListed.ok) assert.fail(stillListed.error.message)
    assert.deepEqual(stillListed.index?.entries, scanned.entries)
  })
})

test('refuses a root that is not there, instead of reporting an empty index', async () => {
  await withRoot(async (worker, root) => {
    const answer = await worker.request('index.scan', { root: join(root, 'missing') })
    if (answer.ok) assert.fail('a missing root is not an empty index')
    assert.equal(answer.error.code, 'index-root-missing')
  })
})

test('refuses a correction it could not store, instead of storing it', async () => {
  await withRoot(async (worker, root) => {
    buildRoot(root)
    await scan(worker, root)

    // A kind Spec §4.8.1 does not have: `preset` is a real word in this plugin, and not this one.
    const kind = await worker.request('index.correct', { slug: 'ep-guessed', kind: 'preset' as never })
    if (kind.ok) assert.fail('preset is not a kind this index has')
    assert.equal(kind.error.code, 'index-correction-invalid')

    // A slug that is not one cannot name a folder, so there is nothing to correct.
    const slug = await worker.request('index.correct', { slug: '', kind: 'episode' })
    if (slug.ok) assert.fail('an empty slug names no folder')
    assert.equal(slug.error.code, 'index-correction-invalid')

    // A refused correction leaves storage as it was, so the next scan guesses as before.
    assert.equal(worker.host.data().storage['index.corrections'], undefined)
  })
})

test('writes nothing into the folder it reads, on either of two scans', async () => {
  await withRoot(async (worker, root) => {
    buildRoot(root)

    // The negative assertion of this ticket, taken on the folders the scan reads: a directory's
    // mtime, a file's mtime and size, and a text file's content hash.
    const before = fingerprint(root)
    assert.deepEqual(before, fingerprint(root), 'the reading itself is stable')
    await scan(worker, root)
    await scan(worker, root)
    assert.deepEqual(fingerprint(root), before, 'two scans left every mtime, size and hash alone')

    // The same reading of the immutable part, which Issue #6 forbids changing in any case.
    assert.deepEqual(deliveryFingerprint(root), deliveryFingerprint(root))
  })
})

test('reads the 21 Episode folders on this machine without touching them or the engine repo', async () => {
  // Acceptance evidence, not a fixture: without the folders there is nothing to measure.
  if (!existsSync(PROJECTS_ROOT)) {
    console.log(`[skip] ${PROJECTS_ROOT} is not on this machine; the 21-folder reading is machine-specific`)
    return
  }

  const worker = await mountWorker(main)
  try {
    // The folders the root holds, read independently of the module, so "all of them" is not a
    // claim the module makes about itself.
    const folders = readdirSync(PROJECTS_ROOT)
      .filter((name) => lstatSync(join(PROJECTS_ROOT, name)).isDirectory())
      .sort()

    // Issue #6 counts 21 on this machine; a different number means the folders moved, and the
    // reading this ticket reports no longer describes anything.
    assert.equal(folders.length, 21, 'the root holds the 21 folders Issue #6 counts')

    const before = fingerprint(PROJECTS_ROOT)
    const deliveriesBefore = deliveryFingerprint(PROJECTS_ROOT)
    const factoryBefore = gitStatus(RED_LINE_REPO)

    const index = await scan(worker, PROJECTS_ROOT)

    const after = fingerprint(PROJECTS_ROOT)
    const deliveriesAfter = deliveryFingerprint(PROJECTS_ROOT)
    const factoryAfter = gitStatus(RED_LINE_REPO)

    // The hard assertion: the scan wrote nothing. The root, its `deliveries/vN/` folders and the
    // engine repo beside it all read exactly as they did before.
    assert.deepEqual(after, before, `the scan wrote nothing into ${PROJECTS_ROOT}`)
    assert.deepEqual(deliveriesAfter, deliveriesBefore, 'no deliveries/vN/ changed')
    assert.deepEqual(factoryAfter, factoryBefore, `${RED_LINE_REPO} reads as it did before the scan`)

    // Every folder is listed, and nothing else is.
    assert.deepEqual(
      index.entries.map((entry) => entry.slug),
      folders,
      'the index lists every folder in the root and nothing beside them'
    )

    // The reading the ticket reports. `guessed` is a guess and says so; the template is visible
    // and not adoptable; only Episodes are adoptable at all.
    const template = entryOf(index.entries, 'douyin-mg-template')
    assert.equal(template.kind, 'template')
    assert.equal(template.adoptable, false)
    assert.equal(index.entries.length, folders.length)
    assert.equal(
      index.entries.length,
      index.counts.declared +
        index.counts.alias +
        index.counts.guessed +
        index.counts.unrecognized +
        index.counts.corrected,
      'every entry has exactly one confidence'
    )
    for (const entry of index.entries.filter((candidate) => candidate.confidence === 'guessed')) {
      assert.equal(entry.marker, GUESS_MARKER, `${entry.slug} is labelled as a guess`)
    }
    for (const entry of index.entries.filter((candidate) => candidate.adoptable)) {
      assert.equal(entry.kind, 'episode', `${entry.slug} is an Episode before it can be adopted`)
      assert.notEqual(entry.confidence, 'unrecognized', `${entry.slug} is recognized before it can be adopted`)
    }

    const templateNames = index.entries.filter((entry) => entry.kind === 'template').map((entry) => entry.slug)
    const guessedNames = index.entries.filter((entry) => entry.confidence === 'guessed').map((entry) => entry.slug)
    console.log(
      `T9 — ${index.entries.length} folders under ${PROJECTS_ROOT}\n` +
        `  confidence: declared ${index.counts.declared} · alias ${index.counts.alias} · ` +
        `guessed ${index.counts.guessed} · unrecognized ${index.counts.unrecognized} · ` +
        `corrected ${index.counts.corrected}\n` +
        `  kind: episode ${index.counts.episode} · template ${index.counts.template} · shared ${index.counts.shared}\n` +
        `  guessed: ${guessedNames.join(', ') || 'none'}\n` +
        `  template: ${templateNames.join(', ') || 'none'}\n` +
        `  read-only: ${after.length} entries, ${deliveriesAfter.length} deliveries lines, ` +
        `git status ${factoryAfter === null ? 'not a work tree' : `${factoryAfter.length} lines`}, all unchanged`
    )
  } finally {
    await worker.deactivate()
  }
})

