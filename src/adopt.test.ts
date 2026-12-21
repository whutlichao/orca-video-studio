// T9 at the worker seam: 「采纳」and 「按既有产物认账」(Spec §5 T9, §4.8.2) are observed only
// through `mountWorker`, against real folders in a temporary directory — never against the folders
// a person actually works in, and never against a fixture committed to this repository. Nothing
// here imports src/adopt.ts's behaviour: which file a descriptor is written under, how a template
// is told from an Episode and how a Stage Run folder is named are that module's own business, and
// a rewrite behind the seam must not break these cases. What it imports from the module are types
// only, and only the contract's vocabulary: a Stage name, the nine of them in flow order.
import { assert, mountWorker, test, type TestWorker } from 'orca/testing'
import { createHash } from 'node:crypto'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import type { StageName } from './stages'
import * as main from './worker'

/** The nine Stages of the flow, in flow order (Spec §4.3.2). Written out, not imported: a rename
 *  in the module must break this case rather than follow it. */
const STAGE_ORDER: readonly StageName[] = [
  'script',
  'voice',
  'lip-sync',
  'render',
  'mix',
  'qa',
  'review',
  'delivery',
  'hygiene'
]

/** The Preset an adopting person picks; the plugin ships no default, so a case must name one. */
const PRESET = { id: 'chaoai-v3', version: '3.0.0' }

function sha256(bytes: string): string {
  return createHash('sha256').update(bytes, 'utf8').digest('hex')
}

/** One mounted worker and one temporary root, both gone when the case ends. */
async function withRoot(run: (worker: TestWorker, root: string) => Promise<void>): Promise<void> {
  const worker = await mountWorker(main)
  const root = mkdtempSync(join(tmpdir(), 'video-studio-adopt-'))
  try {
    await run(worker, root)
  } finally {
    await worker.deactivate()
    rmSync(root, { recursive: true, force: true })
  }
}

/** A folder under the root with the files a case declares, its parents created as needed. */
function folder(root: string, name: string, files: Record<string, string> = {}): string {
  const dir = join(root, name)
  mkdirSync(dir, { recursive: true })
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true })
    writeFileSync(join(dir, path), text)
  }
  return dir
}

/** The descriptor on disk, decoded as the loose record a case reads field by field. */
function descriptorOnDisk(dir: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(dir, 'episode.video.json'), 'utf8')) as Record<string, unknown>
}

/** Every `.bak-<ISO8601>` copy this folder holds, whatever file it was taken of. */
function backupsIn(dir: string): string[] {
  return readdirSync(dir).filter((name) => /\.bak-\d{4}-\d{2}-\d{2}T[0-9:.]+Z$/.test(name))
}

/** Every file under `dir`, as relative path -> sha256 of its bytes: what a red line must not move. */
function treeHash(dir: string): Record<string, string> {
  const hashes: Record<string, string> = {}
  const walk = (relative: string): void => {
    const absolute = relative === '' ? dir : join(dir, relative)
    for (const name of readdirSync(absolute).sort()) {
      const path = relative === '' ? name : `${relative}/${name}`
      const stat = lstatSync(join(dir, path))
      if (stat.isDirectory()) walk(path)
      else if (stat.isFile()) hashes[path] = sha256(readFileSync(join(dir, path), 'utf8'))
    }
  }
  walk('')
  return hashes
}

/** The nine Stage names and their states, as the worker reports them for one Episode. */
async function stageStates(worker: TestWorker, dir: string): Promise<Record<string, string>> {
  const status = await worker.request('stage.status', { dir })
  if (!status.ok) assert.fail(status.error.message)
  const states: Record<string, string> = {}
  for (const row of status.stages) states[row.name] = row.state.state
  return states
}

test('a first adoption writes a descriptor with all nine Stages pending and the Stage Run folders', async () => {
  await withRoot(async (worker, root) => {
    const dir = folder(root, 'ep-launch', {
      'script_v2.md': '# script\n',
      'shots.js': 'export const shots = []\n',
      'index.html': '<!doctype html>\n',
      'deliveries/v1/launch-16x9.mp4': 'mp4 bytes'
    })
    const before = readdirSync(dir).sort()

    const answer = await worker.request('episode.adopt', { dir, preset: PRESET })
    if (!answer.ok) assert.fail(answer.error.message)

    assert.equal(answer.outcome, 'adopted')
    assert.equal(answer.created, true)
    assert.equal(answer.directory, dir)
    assert.equal(answer.slug, 'ep-launch')
    // Nothing was there to touch, so nothing was copied.
    assert.deepEqual(answer.backedUp, [])
    assert.deepEqual(answer.stageNames, [...STAGE_ORDER])
    assert.equal(answer.stageRunsReady, true)

    const descriptor = descriptorOnDisk(dir)
    assert.equal(descriptor.schemaVersion, 1)
    assert.equal(descriptor.slug, 'ep-launch')
    assert.deepEqual(descriptor.preset, PRESET)
    assert.deepEqual(descriptor.paths, {
      script: 'script_v2.md',
      shots: 'shots.js',
      timeline: 'index.html',
      deliveries: 'deliveries/'
    })
    // The product of a first adoption is nine rows and no more: guessing a result is the claim
    // action's job, done later and only when a person asks for it.
    const stages = descriptor.stages as Record<string, { state: string }>
    assert.deepEqual(Object.keys(stages).sort(), [...STAGE_ORDER].sort())
    for (const name of STAGE_ORDER) assert.equal(stages[name].state, 'pending')
    assert.equal((descriptor.adoptedFrom as { path: string }).path, dir)
    assert.match(String((descriptor.adoptedFrom as { at: string }).at), /^\d{4}-\d{2}-\d{2}T[0-9:.]+Z$/)

    // The folder layout is as it was: one descriptor and one new folder, and the Delivery beside
    // both of them untouched.
    const added = readdirSync(dir)
      .filter((name) => !before.includes(name))
      .sort()
    assert.deepEqual(added, ['episode.video.json', basename(answer.stageRuns)])
    for (const name of STAGE_ORDER) assert.ok(statSync(join(answer.stageRuns, name)).isDirectory())
    assert.deepEqual(readdirSync(join(dir, 'deliveries', 'v1')), ['launch-16x9.mp4'])

    // The Stage machine reads the rows the adoption wrote, without a second store to consult.
    assert.deepEqual(await stageStates(worker, dir), {
      script: 'pending',
      voice: 'pending',
      'lip-sync': 'pending',
      render: 'pending',
      mix: 'pending',
      qa: 'pending',
      review: 'pending',
      delivery: 'pending',
      hygiene: 'pending'
    })
  })
})

test('a second adoption answers already-adopted, writes no byte and leaves no second backup', async () => {
  await withRoot(async (worker, root) => {
    const dir = folder(root, 'ep-twice', {
      'script_v1.md': '# script\n',
      'shots.js': 'export const shots = []\n'
    })

    const first = await worker.request('episode.adopt', { dir, preset: PRESET })
    if (!first.ok) assert.fail(first.error.message)
    const text = readFileSync(join(dir, 'episode.video.json'), 'utf8')
    assert.equal(first.sha256, sha256(text))
    const listing = readdirSync(dir).sort()

    const second = await worker.request('episode.adopt', { dir, preset: PRESET })
    if (!second.ok) assert.fail(second.error.message)

    assert.equal(second.outcome, 'already-adopted')
    assert.equal(second.created, false)
    // Spec §4.8.2's idempotence row: no file, and no second copy of one.
    assert.deepEqual(second.backedUp, [])
    assert.equal(second.sha256, first.sha256)
    assert.equal(readFileSync(join(dir, 'episode.video.json'), 'utf8'), text)
    assert.deepEqual(readdirSync(dir).sort(), listing)
    assert.deepEqual(backupsIn(dir), [])
  })
})

test('a template or a shared entry is refused, and neither is written into', async () => {
  await withRoot(async (worker, root) => {
    // A template by name, carrying a template/ folder of its own and no Delivery.
    const template = folder(root, 'douyin-mg-template', { 'template/DESIGN_SYSTEM.md': '# design\n' })
    const refusedTemplate = await worker.request('episode.adopt', { dir: template, preset: PRESET })
    if (refusedTemplate.ok) assert.fail('a template must not be adoptable')
    assert.equal(refusedTemplate.error.code, 'adopt-not-adoptable')

    // A shared entry by name: it points at what the Episodes share, not at one of them.
    const shared = folder(root, 'brand', { 'logo.svg': '<svg />\n' })
    const refusedShared = await worker.request('episode.adopt', { dir: shared, preset: PRESET })
    if (refusedShared.ok) assert.fail('a shared entry must not be adoptable')
    assert.equal(refusedShared.error.code, 'adopt-not-adoptable')

    for (const dir of [template, shared]) {
      assert.deepEqual(readdirSync(dir).filter((name) => name.endsWith('episode.video.json')), [])
      assert.deepEqual(readdirSync(dir).filter((name) => name.startsWith('stage-runs')), [])
      assert.deepEqual(backupsIn(dir), [])
    }
  })
})

test('adopting a retired .chaoai.json copies it to a dated backup, keeps the original and migrates first', async () => {
  await withRoot(async (worker, root) => {
    const legacy = {
      schemaVersion: 1,
      slug: 'ep-legacy',
      title: '旧片',
      preset: PRESET,
      paths: { script: 'script_v1.md', shots: 'shots.js', deliveries: 'deliveries/' },
      stages: {}
    }
    // The folder's own name differs from the slug the retired descriptor declares: §4.1.1 decouples
    // the two, and an adoption must keep the identity the Episode already has.
    const dir = folder(root, 'ep-legacy-folder', {
      'legacy.chaoai.json': `${JSON.stringify(legacy, null, 2)}\n`,
      'script_v1.md': '# script\n',
      'shots.js': 'export const shots = []\n'
    })

    const answer = await worker.request('episode.adopt', { dir, preset: PRESET })
    if (!answer.ok) assert.fail(answer.error.message)

    assert.equal(answer.outcome, 'adopted')
    assert.equal(answer.slug, 'ep-legacy')
    // One copy, named after the file it copies and dated the way ISO8601 writes an instant.
    assert.equal(answer.backedUp.length, 1)
    assert.match(answer.backedUp[0], /legacy\.chaoai\.json\.bak-\d{4}-\d{2}-\d{2}T[0-9:.]+Z$/)
    assert.equal(readFileSync(answer.backedUp[0], 'utf8'), `${JSON.stringify(legacy, null, 2)}\n`)
    // Copied, not moved: the retired file is still where it was.
    assert.ok(existsSync(join(dir, 'legacy.chaoai.json')))

    const descriptor = descriptorOnDisk(dir)
    assert.equal(descriptor.slug, 'ep-legacy')
    assert.deepEqual(descriptor.aliases, ['legacy.chaoai.json'])
    assert.equal((descriptor.stages as Record<string, { state: string }>).render.state, 'pending')

    // The second adoption is the migration's `already-adopted`, not a second backup.
    const second = await worker.request('episode.adopt', { dir, preset: PRESET })
    if (!second.ok) assert.fail(second.error.message)
    assert.equal(second.outcome, 'already-adopted')
    assert.deepEqual(second.backedUp, [])
    assert.equal(backupsIn(dir).length, 1)
  })
})

/** The Episode a claim case adopts: a script, a Shot table and two Delivery versions. */
function claimable(): Record<string, string> {
  return {
    'script_v1.md': '# script\n',
    'shots.js': 'export const shots = []\n',
    'deliveries/v1/one.mp4': 'v1 bytes',
    'deliveries/v2/launch.mp4': 'v2 bytes',
    'deliveries/v2/SHA256SUMS.txt': '0a74  launch.mp4\n'
  }
}

test('认账 defaults to a Dry Run: it lists the Gate each claim rests on and writes nothing', async () => {
  await withRoot(async (worker, root) => {
    const dir = folder(root, 'ep-claim', claimable())
    const adopted = await worker.request('episode.adopt', { dir, preset: PRESET })
    if (!adopted.ok) assert.fail(adopted.error.message)

    const before = treeHash(dir)
    const answer = await worker.request('episode.claimArtifacts', { dir })
    if (!answer.ok) assert.fail(answer.error.message)

    // ADR-0009: the destructive default is Dry Run, and the answer says which run it was.
    assert.equal(answer.dryRun, true)

    // Two Stages have evidence a Gate can judge today, in flow order: the script and the Delivery.
    assert.deepEqual(
      answer.claims.map((claim) => claim.stage),
      ['script', 'delivery']
    )
    const script = answer.claims[0]
    assert.equal(script.gate, 'gate:artifact.present')
    assert.deepEqual(script.evidence, ['script_v1.md'])
    assert.match(script.fingerprint, /^sha256:[0-9a-f]{64}$/)
    assert.deepEqual(
      script.outputs.map((output) => output.path),
      ['script_v1.md']
    )
    assert.equal(script.outputs[0].bytes, '# script\n'.length)
    assert.equal(script.outputs[0].sha256, sha256('# script\n'))

    const delivery = answer.claims[1]
    assert.equal(delivery.gate, 'gate:delivery.versioned')
    // The newest version folder is the Delivery, and a Delivery is a folder, not one file.
    assert.deepEqual(delivery.evidence, ['deliveries/v2'])
    assert.deepEqual(
      delivery.outputs.map((output) => output.path),
      ['deliveries/v2/SHA256SUMS.txt', 'deliveries/v2/launch.mp4']
    )

    // Every other Stage is left pending, and the answer says why rather than staying silent.
    assert.deepEqual(
      answer.leftPending.map((row) => row.stage),
      ['voice', 'lip-sync', 'render', 'mix', 'qa', 'review', 'hygiene']
    )
    for (const row of answer.leftPending) assert.equal(row.reason, 'no-gate')

    // A Dry Run is a read: not one byte of the folder moved, Delivery included.
    assert.deepEqual(treeHash(dir), before)
    for (const state of Object.values(await stageStates(worker, dir))) assert.equal(state, 'pending')
  })
})

test('dryRun: false records the claimed Stages as succeeded with the fingerprint the machine computes', async () => {
  await withRoot(async (worker, root) => {
    const dir = folder(root, 'ep-written', claimable())
    const adopted = await worker.request('episode.adopt', { dir, preset: PRESET })
    if (!adopted.ok) assert.fail(adopted.error.message)
    const before = treeHash(dir)

    const answer = await worker.request('episode.claimArtifacts', { dir, dryRun: false })
    if (!answer.ok) assert.fail(answer.error.message)
    assert.equal(answer.dryRun, false)

    // The recorded rows survive the machine's own re-derivation: still `succeeded`, not `stale`,
    // which is only true because the fingerprint written is the one the machine computes now.
    const states = await stageStates(worker, dir)
    assert.equal(states.script, 'succeeded')
    assert.equal(states.delivery, 'succeeded')
    assert.equal(states.render, 'pending')
    assert.equal(states.hygiene, 'pending')

    const stages = descriptorOnDisk(dir).stages as Record<string, Record<string, unknown>>
    assert.equal(stages.script.state, 'succeeded')
    assert.match(String(stages.script.fingerprint), /^sha256:[0-9a-f]{64}$/)
    assert.match(String(stages.script.runId), /^run-adopted-[0-9a-f]{12}$/)
    assert.deepEqual(stages.delivery.outputs, answer.claims[1].outputs)

    // The red line: the Delivery is read and referenced, never rewritten.
    const after = treeHash(dir)
    const delivered = Object.keys(before).filter((path) => path.startsWith('deliveries/'))
    assert.ok(delivered.length > 0)
    for (const path of delivered) assert.equal(after[path], before[path], `${path} must not change`)
    assert.deepEqual(Object.keys(after).filter((path) => path.startsWith('deliveries/')), delivered)

    // Claiming again finds nothing new: both Stages already hold a result.
    const again = await worker.request('episode.claimArtifacts', { dir, dryRun: false })
    if (!again.ok) assert.fail(again.error.message)
    assert.deepEqual(again.claims, [])
    assert.deepEqual(
      again.leftPending.filter((row) => row.reason === 'not-pending').map((row) => row.stage),
      ['script', 'delivery']
    )
  })
})

test('a Stage whose artifact is not on disk stays pending, and the answer says which reason', async () => {
  await withRoot(async (worker, root) => {
    // An empty folder adopted as it is: the placeholder paths are not on disk, so nothing can be
    // claimed — which is the whole point of adoption producing `pending` and nothing else.
    const dir = folder(root, 'ep-bare', {})
    const adopted = await worker.request('episode.adopt', { dir, preset: PRESET })
    if (!adopted.ok) assert.fail(adopted.error.message)

    const answer = await worker.request('episode.claimArtifacts', { dir })
    if (!answer.ok) assert.fail(answer.error.message)
    assert.deepEqual(answer.claims, [])
    const reasons: Record<string, string> = {}
    for (const row of answer.leftPending) reasons[row.stage] = row.reason
    assert.equal(reasons.script, 'no-artifact')
    assert.equal(reasons.delivery, 'no-artifact')
    assert.equal(reasons.render, 'no-gate')
  })
})

test('has no batch form and no first-run migration: a mounted worker writes nothing by itself', async () => {
  // Planting the folders a person already has, then starting the worker, is the closest thing to
  // "first run" this plugin has. It must stay a read (ADR-0011).
  const root = mkdtempSync(join(tmpdir(), 'video-studio-adopt-run-'))
  try {
    folder(root, 'ep-one', { 'script_v1.md': '# s\n', 'deliveries/v1/one.mp4': 'bytes' })
    folder(root, 'ep-two', { 'legacy.chaoai.json': '{}\n' })
    const before = treeHash(root)

    const worker = await mountWorker(main)
    try {
      assert.deepEqual(treeHash(root), before)
      // There is no request that adopts a root: the only adopt takes one Episode folder.
      await assert.rejects(
        worker.request('episode.adoptAll' as 'episode.adopt', { root } as never),
        /episode\.adoptAll/
      )
      await assert.rejects(
        worker.request('episode.migrateAll' as 'episode.adopt', { root } as never),
        /episode\.migrateAll/
      )
    } finally {
      await worker.deactivate()
    }
    assert.deepEqual(treeHash(root), before)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('refuses a request it cannot act on, before writing anything', async () => {
  await withRoot(async (worker, root) => {
    const dir = folder(root, 'ep-checks', { 'script_v1.md': '# s\n', 'shots.js': '[]\n' })

    // Spec §4.4.5: a Preset's thresholds live in Preset data, so the kernel has no default to guess.
    const noPreset = await worker.request('episode.adopt', { dir } as never)
    if (noPreset.ok) assert.fail('adoption must name the Preset it binds')
    assert.equal(noPreset.error.code, 'adopt-request-invalid')

    const missing = await worker.request('episode.adopt', {
      dir: join(root, 'not-here'),
      preset: PRESET
    })
    if (missing.ok) assert.fail('a folder that is not there must not be adopted')
    assert.equal(missing.error.code, 'adopt-directory-missing')

    // §4.1.1: `slug` is kebab-case, and a folder name is not always one. The refusal names the way out.
    const spaces = folder(root, 'Voice Clone AB', { 'script_v1.md': '# s\n', 'shots.js': '[]\n' })
    const refused = await worker.request('episode.adopt', { dir: spaces, preset: PRESET })
    if (refused.ok) assert.fail('a slug this build cannot store must be refused, not rewritten')
    assert.equal(refused.error.code, 'adopt-request-invalid')
    assert.match(refused.error.message, /kebab-case/)
    assert.deepEqual(readdirSync(spaces).filter((name) => name === 'episode.video.json'), [])

    const named = await worker.request('episode.adopt', {
      dir: spaces,
      preset: PRESET,
      slug: 'voice-clone-ab'
    })
    if (!named.ok) assert.fail(named.error.message)
    assert.equal(named.slug, 'voice-clone-ab')
    assert.equal(descriptorOnDisk(spaces).slug, 'voice-clone-ab')
  })
})

test('takes a paths correction, and says in a notice when a path is a placeholder', async () => {
  await withRoot(async (worker, root) => {
    // Nothing in this folder is a script or a Shot table, so both required paths fall back to the
    // names an Episode is expected to use, and the answer says so rather than presenting a guess.
    const bare = folder(root, 'ep-bare-paths', { 'notes.md': '# notes\n' })
    const adopted = await worker.request('episode.adopt', { dir: bare, preset: PRESET, title: '空片' })
    if (!adopted.ok) assert.fail(adopted.error.message)

    assert.deepEqual(adopted.notices.map((notice) => notice.code), [
      'conventional-path',
      'conventional-path'
    ])
    assert.deepEqual(descriptorOnDisk(bare).paths, {
      script: 'script.md',
      shots: 'shots.json',
      deliveries: 'deliveries/'
    })
    assert.equal(descriptorOnDisk(bare).title, '空片')

    // A caller who knows better says so, and adoption keeps the correction instead of inferring.
    const corrected = folder(root, 'ep-corrected', {
      'copy_final.md': '# copy\n',
      'shots.js': '[]\n'
    })
    const answer = await worker.request('episode.adopt', {
      dir: corrected,
      preset: PRESET,
      paths: { script: 'copy_final.md' }
    })
    if (!answer.ok) assert.fail(answer.error.message)
    const paths = descriptorOnDisk(corrected).paths as Record<string, string>
    assert.equal(paths.script, 'copy_final.md')
    // The Shot table was still inferred, and the answer marks that one as a guess.
    assert.deepEqual(answer.notices.map((notice) => notice.code), ['inferred-path'])
  })
})

test('a descriptor this plugin did not adopt still answers already-adopted, and keeps what it holds', async () => {
  await withRoot(async (worker, root) => {
    const handwritten = {
      schemaVersion: 1,
      slug: 'ep-hand-written',
      title: '手写',
      preset: PRESET,
      paths: { script: 'script.md', shots: 'shots.json', deliveries: 'deliveries/' },
      stages: { render: { state: 'skipped', skipReason: 'not this time' } }
    }
    const dir = folder(root, 'ep-hand-written', {
      'episode.video.json': `${JSON.stringify(handwritten, null, 2)}\n`,
      'script.md': '# s\n',
      'shots.json': '[]\n'
    })
    const before = readFileSync(join(dir, 'episode.video.json'), 'utf8')

    const answer = await worker.request('episode.adopt', { dir, preset: PRESET })
    if (!answer.ok) assert.fail(answer.error.message)

    assert.equal(answer.outcome, 'already-adopted')
    assert.equal(answer.created, false)
    assert.deepEqual(answer.backedUp, [])
    // A descriptor that answers is left as its owner wrote it, run folders included: adoption does
    // not quietly add the nine Stage Run folders to an Episode that never got them.
    assert.equal(answer.stageRunsReady, false)
    // Spec §4.8.2's idempotence row: a second adoption touches nothing, and the Stage a person had
    // already skipped is still skipped.
    assert.equal(readFileSync(join(dir, 'episode.video.json'), 'utf8'), before)
    assert.deepEqual(backupsIn(dir), [])
  })
})

test('refuses to adopt over a descriptor this build cannot read', async () => {
  await withRoot(async (worker, root) => {
    const tooNew = {
      schemaVersion: 2,
      slug: 'ep-from-the-future',
      title: '未来',
      preset: PRESET,
      paths: { script: 'script.md', shots: 'shots.json', deliveries: 'deliveries/' },
      stages: {}
    }
    const dir = folder(root, 'ep-from-the-future', {
      'episode.video.json': `${JSON.stringify(tooNew, null, 2)}\n`
    })
    const before = readFileSync(join(dir, 'episode.video.json'), 'utf8')

    const answer = await worker.request('episode.adopt', { dir, preset: PRESET })
    if (answer.ok) assert.fail('a descriptor from a newer schemaVersion must not be adopted over')
    assert.equal(answer.error.code, 'adopt-descriptor-refused')
    assert.match(answer.error.message, /schemaVersion 2/)
    assert.equal(readFileSync(join(dir, 'episode.video.json'), 'utf8'), before)
  })
})

test('an alias that already carries Stage Runs is migrated, and no Stage row is rewritten', async () => {
  await withRoot(async (worker, root) => {
    const legacy = {
      schemaVersion: 1,
      slug: 'ep-with-runs',
      title: '有记录',
      preset: PRESET,
      paths: { script: 'script_v1.md', shots: 'shots.js', deliveries: 'deliveries/' },
      stages: {
        render: {
          state: 'succeeded',
          runId: 'run-7f3a',
          fingerprint: 'sha256:1b9e',
          outputs: []
        }
      }
    }
    const dir = folder(root, 'ep-with-runs', {
      'ep-with-runs.chaoai.json': `${JSON.stringify(legacy, null, 2)}\n`,
      'script_v1.md': '# s\n',
      'shots.js': '[]\n'
    })

    const answer = await worker.request('episode.adopt', { dir, preset: PRESET })
    if (!answer.ok) assert.fail(answer.error.message)

    assert.equal(answer.outcome, 'already-adopted')
    // The migration is what wrote the canonical descriptor, and its copy is reported.
    assert.equal(answer.created, true)
    assert.equal(answer.backedUp.length, 1)
    const stages = descriptorOnDisk(dir).stages as Record<string, { state: string; runId?: string }>
    // A row nobody asked to change is not demoted to `pending` on the way through adoption.
    assert.equal(stages.render.state, 'succeeded')
    assert.equal(stages.render.runId, 'run-7f3a')
  })
})

test('a plain-name script the folder really holds is read as evidence, not called a placeholder', async () => {
  await withRoot(async (worker, root) => {
    // `script.md` carries no revision number, so the versioned-script rule does not see it — but the
    // file is right there, and a notice claiming it "is not on disk yet" would be false.
    const dir = folder(root, 'ep-plain', { 'script.md': '# my script\n', 'shots.json': '[]\n' })
    const answer = await worker.request('episode.adopt', { dir, preset: PRESET })
    if (!answer.ok) assert.fail(answer.error.message)

    assert.deepEqual(descriptorOnDisk(dir).paths, {
      script: 'script.md',
      shots: 'shots.json',
      deliveries: 'deliveries/'
    })
    assert.deepEqual(answer.notices.map((notice) => notice.code), ['inferred-path', 'inferred-path'])
    for (const notice of answer.notices) {
      assert.match(notice.message, /read from this folder/)
      assert.ok(!/not on disk/.test(notice.message), notice.message)
    }
  })
})
