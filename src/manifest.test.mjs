// Contract checks for orca-plugin.json: the declarations this ticket promises (Spec §4.5),
// the reserved slots left empty, the ADR-0002 rule that no persisted name carries a publisher
// or owner, and Orca's own refusal of an unknown key.
//
// `orca plugin test .` runs this in plain Node on the author's machine, so it may read files
// and run the Orca CLI; nothing here needs Orca's sandbox.
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const manifestFile = join(root, 'orca-plugin.json')
const manifest = JSON.parse(readFileSync(manifestFile, 'utf8'))

/** A manifest path as a file on disk, so a renamed entry cannot pass by accident. */
const entry = (path) => join(root, path)

test('declares the identity this ticket ships, with no publisher', () => {
  assert.equal(manifest.manifestVersion, 2)
  assert.equal(manifest.id, 'video-studio')
  assert.equal(manifest.name, 'Orca Video Studio')
  assert.match(manifest.version, /^\d+\.\d+\.\d+$/)
  assert.equal(manifest.license, 'MIT')
  assert.equal(manifest.execution, 'trusted-worker')
  assert.equal(manifest.engines?.orca, '>=1.4.300')
  assert.equal(manifest.pluginApi, 1)
  // ADR-0002: Orca derives the publisher from the install source, so writing one is a lie.
  assert.equal(Object.hasOwn(manifest, 'publisher'), false)
  // An id starting with `orca-` is reserved for Orca's own catalog.
  assert.equal(manifest.id.startsWith('orca-'), false)
  assert.ok(existsSync(entry(manifest.main)), `main ${manifest.main} exists`)
})

test('asks for the five capabilities and no more', () => {
  assert.deepEqual(manifest.capabilities, [
    { kind: 'workspace:read' },
    { kind: 'storage:own' },
    { kind: 'settings:own' },
    { kind: 'notifications:show' },
    { kind: 'terminal:send' }
  ])
})

test('contributes the console panel, the Episode editor and the left status bar item', () => {
  assert.equal(manifest.contributes.panels.length, 1)
  const [panel] = manifest.contributes.panels
  assert.deepEqual(
    { id: panel.id, title: panel.title, icon: panel.icon, ui: panel.ui, whenHidden: panel.whenHidden },
    { id: 'console', title: 'Video Studio', icon: 'play', ui: 'html', whenHidden: 'keep' }
  )
  assert.ok(existsSync(entry(panel.entry)), `panel entry ${panel.entry} exists`)

  assert.equal(manifest.contributes.customEditors.length, 1)
  const [editor] = manifest.contributes.customEditors
  assert.deepEqual(
    {
      id: editor.id,
      title: editor.title,
      extensions: editor.extensions,
      priority: editor.priority,
      frame: editor.frame,
      contentKind: editor.contentKind
    },
    {
      id: 'episode',
      title: 'Episode',
      extensions: ['.video.json'],
      priority: 'default',
      frame: 'any',
      contentKind: 'text'
    }
  )
  assert.ok(existsSync(entry(editor.entry)), `editor entry ${editor.entry} exists`)

  assert.equal(manifest.contributes.statusBarItems.length, 1)
  const [item] = manifest.contributes.statusBarItems
  assert.deepEqual(
    { id: item.id, text: item.text, icon: item.icon, alignment: item.alignment, tone: item.tone },
    { id: 'queue', text: 'Video Studio · Idle', icon: 'layers', alignment: 'left', tone: 'neutral' }
  )
  // Spec §4.10: pressing the item lands the console on Queue, so it names one of our commands.
  assert.equal(item.command, 'video-studio.queue.focus')
})

test('contributes one command: the status bar item landing the console on Queue', () => {
  assert.deepEqual(manifest.contributes.commands, [
    { id: 'video-studio.queue.focus', title: 'Video Studio: Open Queue' }
  ])
})

test('offers one local MCP server pointed at the entry in this folder', () => {
  assert.equal(manifest.contributes.mcpServers.length, 1)
  const [server] = manifest.contributes.mcpServers
  assert.equal(server.name, 'video-studio')
  assert.equal(server.command, 'node')
  assert.deepEqual(server.args, ['src/mcp-entry.mjs'])
  assert.equal(server.url, undefined, 'a stdio entry, not a remote address')
  assert.ok(existsSync(entry(server.args[0])), `MCP entry ${server.args[0]} exists`)
})

test('declares the four hook slots, fails closed on the three that refuse, and the two events', () => {
  // Spec §4.7.1: H1–H4 are compiled in and cannot be turned off, so the three hooks that refuse a
  // command declare `onError: "deny"`. A hook that times out or throws is then treated as refusing,
  // which is the whole point of a hard red line. `agent.tool.after` only observes, so it declares
  // no `onError` at all: there is nothing for it to refuse.
  assert.deepEqual(manifest.contributes.hooks, [
    { event: 'terminal.send', onError: 'deny' },
    { event: 'agent.tool.before', onError: 'deny' },
    { event: 'agent.tool.after' },
    { event: 'editor.save.before', onError: 'deny' }
  ])
  assert.deepEqual(manifest.contributes.events, [
    { on: 'workspace.created' },
    { on: 'workspace.removed' }
  ])
})

test('leaves every reserved contribution slot empty', () => {
  for (const reserved of ['skills', 'agentHarnesses', 'taskSources', 'connections', 'sidebarCards']) {
    assert.deepEqual(manifest.contributes[reserved], [], reserved)
  }
})

test('names no persisted state, path or setting after a publisher', () => {
  // ADR-0002: a folder install is `local.video-studio` and a published one is
  // `<owner>.video-studio`, so state named after either would split in two.
  const shipped = [
    manifestFile,
    ...readdirSync(join(root, 'src'), { recursive: true })
      .map((name) => join(root, 'src', name))
      .filter((path) => statSync(path).isFile() && !path.includes('.test.'))
  ]
  for (const file of shipped) {
    const text = readFileSync(file, 'utf8')
    assert.doesNotMatch(text, /\blocal\b/i, `no publisher in ${file}`)
    assert.doesNotMatch(text, /whutlichao/i, `no owner in ${file}`)
  }
})

/** A PNG's real pixels and bytes, read from its IHDR, so a cover that no image tool opened still counts. */
const pngSize = (file) => {
  const bytes = readFileSync(file)
  assert.deepEqual([...bytes.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], `${file} is a PNG`)
  assert.equal(bytes.subarray(12, 16).toString('latin1'), 'IHDR', `${file} starts with IHDR`)
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20), size: bytes.length }
}

test('declares the cover and the icon, each inside the Spec §4.4.5 budget', () => {
  // The release visuals Orca reads from the manifest: a square icon and a 16:9 cover. The budget is
  // §4.4.5's (icon ≤ 256 KB and at least 128×128, cover ≤ 1024 KB), checked here so a heavier asset
  // fails this suite instead of the catalog review.
  assert.equal(manifest.icon, 'assets/icon.png')
  assert.equal(manifest.cover?.path, 'assets/cover.png')
  assert.equal(typeof manifest.cover?.alt, 'string')
  assert.ok(manifest.cover.alt.trim() !== '', 'the cover carries alt text a screen reader can read')

  const icon = pngSize(entry(manifest.icon))
  assert.equal(icon.width, icon.height, `the icon is square, got ${icon.width}×${icon.height}`)
  assert.ok(icon.width >= 128, `the icon is at least 128×128, got ${icon.width}`)
  assert.ok(icon.size <= 256 * 1024, `the icon is at most 256 KB, got ${icon.size}`)

  const cover = pngSize(entry(manifest.cover.path))
  assert.ok(cover.size <= 1024 * 1024, `the cover is at most 1024 KB, got ${cover.size}`)
})

test('ships at most six screenshots under 8 MB, and declares none of them', () => {
  // `screenshots[]` is a real manifest key, but Orca refuses an entry under 1280×800 and these are
  // the console's real sidebar width (360px, and the editor's 900px). Declaring them would trade a
  // passing `validate` for a picture nobody took, so they stay release assets the README shows.
  assert.equal(Object.hasOwn(manifest, 'screenshots'), false)

  const dir = join(root, 'assets', 'screenshots')
  const files = readdirSync(dir).filter((name) => name.endsWith('.png'))
  assert.ok(files.length <= 6, `at most 6 screenshots, got ${files.length}`)
  assert.ok(files.length > 0, 'the release ships screenshots')

  let total = 0
  for (const name of files) {
    const shot = pngSize(join(dir, name))
    assert.ok(shot.size > 0, `${name} has bytes`)
    total += shot.size
  }
  assert.ok(total <= 8 * 1024 * 1024, `the screenshots total at most 8 MB, got ${total}`)
})

test('Orca refuses an unknown manifest key', () => {
  const fixture = mkdtempSync(join(tmpdir(), 'video-studio-manifest-'))
  try {
    cpSync(root, fixture, {
      recursive: true,
      filter: (path) => !/(^|[/\\])(\.git|\.orca|node_modules|\.codegraph)([/\\]|$)/.test(path)
    })
    const file = join(fixture, 'orca-plugin.json')
    const copy = JSON.parse(readFileSync(file, 'utf8'))
    copy.contributes.bogusSkeletonKey = true
    writeFileSync(file, JSON.stringify(copy, null, 2))

    const run = spawnSync('orca', ['plugin', 'validate', fixture, '--json'], { encoding: 'utf8' })
    // 2 is plugin_invalid: the manifest was read and refused, not the folder missing.
    assert.equal(run.status, 2, run.stderr)
    const answer = JSON.parse(run.stdout)
    assert.equal(answer.error.code, 'plugin_invalid')
    assert.match(answer.error.message, /unknown key "bogusSkeletonKey"/)

    // The same copy without the extra key is the manifest this ticket ships.
    delete copy.contributes.bogusSkeletonKey
    writeFileSync(file, JSON.stringify(copy, null, 2))
    const clean = spawnSync('orca', ['plugin', 'validate', fixture, '--json'], { encoding: 'utf8' })
    assert.equal(clean.status, 0, clean.stdout)
  } finally {
    rmSync(fixture, { recursive: true, force: true })
  }
})
