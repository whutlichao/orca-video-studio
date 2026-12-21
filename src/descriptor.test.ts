// T1 at the worker seam: the Episode Descriptor is the only way in or out of an Episode (ADR-0003,
// Spec §5 T1), so every case here asks the worker through `mountWorker` against a real temporary
// Episode folder. Nothing in this file imports src/descriptor.ts: how the module reaches the bytes
// is its own business, and a rewrite behind the seam must not break these cases.
import { assert, mountWorker, test, type TestWorker } from 'orca/testing'
import { createHash } from 'node:crypto'
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as main from './worker'

/** The version this build reports, read from the manifest it ships: the test cannot drift from it. */
const PLUGIN_VERSION = JSON.parse(readFileSync(new URL('../orca-plugin.json', import.meta.url), 'utf8')).version

/** A descriptor shaped exactly by the field table in Spec §4.1.1. */
const DESCRIPTOR = {
  schemaVersion: 1,
  slug: 'ep-2026-03-launch',
  title: '三月发布',
  preset: { id: 'chaoai-v3', version: '3.0.0' },
  paths: {
    script: 'script.md',
    shots: 'shots.json',
    timeline: 'index.html',
    assets: 'assets.manifest.json',
    review: 'review/',
    deliveries: 'deliveries/'
  },
  stages: { render: { state: 'stale', runId: 'run-7f3a', fingerprint: 'sha256:1b9e' } }
}

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

/** One mounted worker and one empty Episode folder, both gone when the case ends. */
async function withEpisode(run: (worker: TestWorker, dir: string) => Promise<void>): Promise<void> {
  const worker = await mountWorker(main)
  const dir = mkdtempSync(join(tmpdir(), 'video-studio-descriptor-'))
  try {
    await run(worker, dir)
  } finally {
    await worker.deactivate()
    rmSync(dir, { recursive: true, force: true })
  }
}

test('a 1.0 descriptor read, written back and read again has the same bytes', async () => {
  await withEpisode(async (worker, dir) => {
    const first = await worker.request('descriptor.write', { dir, descriptor: DESCRIPTOR })
    if (!first.ok) assert.fail(first.error.message)

    const read = await worker.request('descriptor.read', { dir })
    if (!read.ok) assert.fail(read.error.message)

    assert.equal(read.file, join(dir, 'episode.video.json'))
    assert.equal(read.deprecated, false)
    assert.deepEqual(read.descriptor, DESCRIPTOR)
    // The hash the reader reports is the hash of what this write put on disk.
    assert.equal(read.sha256, sha256(readFileSync(read.file, 'utf8')))

    const second = await worker.request('descriptor.write', { dir, descriptor: read.descriptor })
    if (!second.ok) assert.fail(second.error.message)

    assert.equal(second.sha256, first.sha256)
    assert.equal(sha256(readFileSync(second.file, 'utf8')), first.sha256)
    // One file, its own name: a write never leaves a second spelling of the descriptor behind.
    assert.deepEqual(readdirSync(dir), ['episode.video.json'])
  })
})

test('refuses a newer schema and names the plugin version that would read it', async () => {
  await withEpisode(async (worker, dir) => {
    const newer = { ...DESCRIPTOR, schemaVersion: 2 }
    writeFileSync(join(dir, 'episode.video.json'), JSON.stringify(newer, null, 2))

    const read = await worker.request('descriptor.read', { dir })
    if (read.ok) assert.fail('a schemaVersion 2 descriptor must be refused')
    assert.equal(read.error.code, 'descriptor-too-new')
    assert.match(read.error.message, /schemaVersion 2/)
    // "names the plugin version it needs" means a person learns what to do: update to this build's line.
    assert.match(read.error.message, new RegExp(PLUGIN_VERSION.replaceAll('.', '\\.')))
    assert.match(read.error.message, /update/i)

    // The gate holds for a write too: an over-new descriptor is not downgraded behind the caller.
    const written = await worker.request('descriptor.write', { dir, descriptor: newer })
    if (written.ok) assert.fail('writing a schemaVersion 2 descriptor must be refused')
    assert.equal(written.error.code, 'descriptor-too-new')
    assert.deepEqual(JSON.parse(readFileSync(join(dir, 'episode.video.json'), 'utf8')), newer)
  })
})

test('reads an undeclared version as 0 with a warning, and refuses to write it back', async () => {
  await withEpisode(async (worker, dir) => {
    const unversioned: Partial<typeof DESCRIPTOR> = { ...DESCRIPTOR }
    delete unversioned.schemaVersion
    const file = join(dir, 'episode.video.json')
    writeFileSync(file, JSON.stringify(unversioned, null, 2))
    const before = readFileSync(file, 'utf8')

    const read = await worker.request('descriptor.read', { dir })
    if (!read.ok) assert.fail(read.error.message)
    // Spec §4.1.2: a missing `schemaVersion` reads as 0 and says so; it is not a silent default.
    assert.equal(read.descriptor.schemaVersion, 0)
    assert.deepEqual(
      read.notices.map((notice) => notice.code),
      ['descriptor-version-missing']
    )

    const written = await worker.request('descriptor.write', { dir, descriptor: read.descriptor })
    if (written.ok) assert.fail('writing an undeclared version must be refused')
    assert.equal(written.error.code, 'descriptor-version-missing')
    assert.match(written.error.message, /migrate/i)
    // A refused write leaves the file exactly as it was: migration is the only way forward.
    assert.equal(readFileSync(file, 'utf8'), before)
  })
})

test('reads a .chaoai.json alias as deprecated, and never writes one', async () => {
  await withEpisode(async (worker, dir) => {
    const legacy = join(dir, 'episode.chaoai.json')
    writeFileSync(legacy, JSON.stringify(DESCRIPTOR, null, 2))

    const read = await worker.request('descriptor.read', { dir })
    if (!read.ok) assert.fail(read.error.message)
    // ADR-0003: the old extension still opens, and the answer says its name is retired.
    assert.equal(read.deprecated, true)
    assert.equal(read.file, legacy)
    assert.deepEqual(
      read.notices.map((notice) => notice.code),
      ['deprecated-extension']
    )
    assert.match(read.notices[0].message, /deprecated/i)
    assert.deepEqual(readdirSync(dir), ['episode.chaoai.json'])

    // A write lands under the one canonical name: no path in this worker produces an alias.
    const written = await worker.request('descriptor.write', { dir, descriptor: read.descriptor })
    if (!written.ok) assert.fail(written.error.message)
    assert.equal(written.file, join(dir, 'episode.video.json'))
    assert.deepEqual(readdirSync(dir).sort(), ['episode.chaoai.json', 'episode.video.json'])
  })
})

test('migrates an alias behind a backup, keeping the original and recording the old name', async () => {
  await withEpisode(async (worker, dir) => {
    const legacy = join(dir, 'episode.chaoai.json')
    writeFileSync(legacy, JSON.stringify(DESCRIPTOR, null, 2))
    const legacyBytes = readFileSync(legacy, 'utf8')

    const migrated = await worker.request('descriptor.migrate', { dir })
    if (!migrated.ok) assert.fail(migrated.error.message)
    assert.equal(migrated.migrated, true)
    assert.deepEqual(migrated.aliases, ['episode.chaoai.json'])

    // Spec §4.1.2: copy first (named after the original, ISO 8601 stamped), write second.
    const backups = readdirSync(dir).filter((name) => name.startsWith('episode.chaoai.json.bak-'))
    assert.equal(backups.length, 1)
    assert.match(backups[0], /^episode\.chaoai\.json\.bak-\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)
    assert.equal(migrated.backup, join(dir, backups[0]))
    assert.equal(readFileSync(join(dir, backups[0]), 'utf8'), legacyBytes)
    // The original stays: only a person deletes it.
    assert.equal(readFileSync(legacy, 'utf8'), legacyBytes)

    const canonical = JSON.parse(readFileSync(join(dir, 'episode.video.json'), 'utf8'))
    assert.equal(canonical.schemaVersion, 1)
    assert.deepEqual(canonical.aliases, ['episode.chaoai.json'])

    // Reading afterwards answers from the canonical file and only warns that the alias is still here.
    const read = await worker.request('descriptor.read', { dir })
    if (!read.ok) assert.fail(read.error.message)
    assert.equal(read.deprecated, false)
    assert.equal(read.file, join(dir, 'episode.video.json'))
    assert.deepEqual(
      read.notices.map((notice) => notice.code),
      ['alias-present']
    )
  })
})

test('migrating twice adds no backup and touches no byte', async () => {
  await withEpisode(async (worker, dir) => {
    writeFileSync(join(dir, 'episode.chaoai.json'), JSON.stringify(DESCRIPTOR, null, 2))
    const first = await worker.request('descriptor.migrate', { dir })
    if (!first.ok) assert.fail(first.error.message)

    const canonical = join(dir, 'episode.video.json')
    const before = readFileSync(canonical, 'utf8')
    const mtimeBefore = statSync(canonical).mtimeMs

    const second = await worker.request('descriptor.migrate', { dir })
    if (!second.ok) assert.fail(second.error.message)
    assert.equal(second.migrated, false)
    assert.equal(second.backup, null)
    assert.equal(readdirSync(dir).filter((name) => name.includes('.bak-')).length, 1)
    assert.equal(readFileSync(canonical, 'utf8'), before)
    assert.equal(sha256(readFileSync(canonical, 'utf8')), first.sha256)
    // Untouched means untouched: not rewritten with the same bytes either.
    assert.equal(statSync(canonical).mtimeMs, mtimeBefore)
  })
})

test('refuses a paths.* value that resolves outside the Episode folder', async () => {
  const outside = mkdtempSync(join(tmpdir(), 'video-studio-outside-'))
  try {
    await withEpisode(async (worker, dir) => {
      const escaping = ['/etc/passwd', '../elsewhere/script.md', '../../script.md']
      for (const script of escaping) {
        const descriptor = { ...DESCRIPTOR, paths: { ...DESCRIPTOR.paths, script } }
        writeFileSync(join(dir, 'episode.video.json'), JSON.stringify(descriptor, null, 2))

        const read = await worker.request('descriptor.read', { dir })
        if (read.ok) assert.fail(`reading must refuse paths.script = ${script}`)
        if (read.error.code !== 'path-escape') assert.fail(`expected a path-escape refusal, got ${read.error.code}`)
        assert.equal(read.error.kind, 'path-escape')
        assert.equal(read.error.path, 'script')
      }

      // spec: "解析后必须仍在该 Episode 目录内" — a link that leads out is the same escape.
      symlinkSync(outside, join(dir, 'linked'))
      const linked = { ...DESCRIPTOR, paths: { ...DESCRIPTOR.paths, assets: 'linked/assets.manifest.json' } }
      writeFileSync(join(dir, 'episode.video.json'), JSON.stringify(linked, null, 2))

      const read = await worker.request('descriptor.read', { dir })
      if (read.ok) assert.fail('a link leading out of the Episode folder must be refused')
      if (read.error.code !== 'path-escape') assert.fail(`expected a path-escape refusal, got ${read.error.code}`)
      assert.equal(read.error.path, 'assets')

      // The write door carries the same discipline; nothing escapes by arriving as an input.
      const written = await worker.request('descriptor.write', {
        dir,
        descriptor: { ...DESCRIPTOR, paths: { ...DESCRIPTOR.paths, shots: '../shots.json' } }
      })
      if (written.ok) assert.fail('writing an escaping path must be refused')
      if (written.error.code !== 'path-escape') assert.fail(`expected a path-escape refusal, got ${written.error.code}`)
      assert.equal(written.error.path, 'shots')
    })
  } finally {
    rmSync(outside, { recursive: true, force: true })
  }
})
