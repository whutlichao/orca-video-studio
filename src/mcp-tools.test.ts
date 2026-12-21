import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { JsonValue } from 'orca'
import { assert, test } from 'orca/testing'
import {
  callTool,
  listResources,
  listTools,
  readResource,
  TOOL_NAMES,
  type ToolContext,
  type ToolStorage
} from './mcp-tools.ts'

const EXPECTED_TOOL_NAMES = [
  'video.episode.list',
  'video.episode.get',
  'video.episode.create',
  'video.episode.adopt',
  'video.episode.migrate',
  'video.stage.status',
  'video.stage.plan',
  'video.stage.run',
  'video.stage.cancel',
  'video.queue.status',
  'video.acceptance.check',
  'video.review.pull',
  'video.review.claim',
  'video.review.reply',
  'video.review.rerender',
  'video.delivery.publish',
  'video.hygiene.plan',
  'video.hygiene.clean',
  'video.preset.list',
  'video.preset.validate'
]

const DESTRUCTIVE_DRY_RUN_TOOLS = [
  'video.episode.create',
  'video.episode.adopt',
  'video.episode.migrate',
  'video.stage.run',
  'video.acceptance.check',
  'video.review.claim',
  'video.review.reply',
  'video.review.rerender',
  'video.delivery.publish',
  'video.hygiene.clean'
]

const READ_ONLY_TOOLS = [
  'video.episode.list',
  'video.episode.get',
  'video.stage.status',
  'video.stage.plan',
  'video.queue.status',
  'video.review.pull',
  'video.hygiene.plan',
  'video.preset.list',
  'video.preset.validate'
]

const EXPECTED_RESOURCE_URIS = [
  'video://episode/<slug>/descriptor',
  'video://episode/<slug>/status',
  'video://episode/<slug>/notes',
  'video://episode/<slug>/acceptance',
  'video://guide/workflow'
]

function fakeStorage(): { storage: ToolStorage; written: Map<string, JsonValue> } {
  const written = new Map<string, JsonValue>()
  return {
    written,
    storage: {
      async get(key) {
        return written.get(key) ?? null
      },
      async set(key, value) {
        written.set(key, value)
      }
    }
  }
}

function makeFixture(): {
  baseDir: string
  projectRoot: string
  episodeDir: string
  presetRoot: string
  written: Map<string, JsonValue>
  ctx: ToolContext
} {
  const baseDir = mkdtempSync(join(tmpdir(), 'video-studio-mcp-tools-'))
  const projectRoot = join(baseDir, 'projects')
  const episodeDir = join(projectRoot, 'demo-episode')
  const presetRoot = join(baseDir, 'presets')
  mkdirSync(join(episodeDir, '.cache'), { recursive: true })
  mkdirSync(join(episodeDir, 'deliveries'), { recursive: true })
  mkdirSync(join(episodeDir, 'review', 'notes', 'N001'), { recursive: true })
  mkdirSync(join(episodeDir, 'gates'), { recursive: true })
  mkdirSync(presetRoot, { recursive: true })

  writeFileSync(
    join(episodeDir, 'episode.video.json'),
    JSON.stringify(
      {
        schemaVersion: 1,
        slug: 'demo-episode',
        title: 'Demo Episode',
        preset: { id: 'demo-preset', version: '1.0.0' },
        paths: {
          script: 'script.md',
          shots: 'shots.json',
          review: 'review',
          deliveries: 'deliveries'
        },
        stages: {
          script: { state: 'pending' },
          voice: { state: 'pending' },
          'lip-sync': { state: 'pending' },
          render: { state: 'pending' },
          mix: { state: 'pending' },
          qa: { state: 'pending' },
          review: { state: 'pending' },
          delivery: { state: 'pending' },
          hygiene: { state: 'pending' }
        },
        settings: { 'acceptance.gates': 'gates/a1-a6.json' }
      },
      null,
      2
    )
  )
  writeFileSync(join(episodeDir, 'script.md'), '第一句。\n第二句。\n')
  writeFileSync(
    join(episodeDir, 'shots.json'),
    JSON.stringify(
      [
        { id: 'S01', from: 0, to: 3 },
        { id: 'S02', from: 3, to: 6 }
      ],
      null,
      2
    )
  )
  writeFileSync(join(episodeDir, '.cache', 'frame.txt'), 'cached frame')
  writeFileSync(
    join(episodeDir, 'review', 'state.json'),
    JSON.stringify(
      {
        shots: ['S01', 'S02'],
        notes: [
          { id: 'N002', shot: 'S02', status: 'open' },
          { id: 'N001', shot: 'S01', status: 'open' }
        ],
        nextNote: 3
      },
      null,
      2
    )
  )
  writeFileSync(
    join(episodeDir, 'review', 'queue.jsonl'),
    '{"id":"N001"}\n{"id":"N002"}\n'
  )
  writeFileSync(
    join(episodeDir, 'gates', 'a1-a6.json'),
    JSON.stringify(
      {
        preset: { id: 'demo-preset', version: '1.0.0' },
        gates: [
          {
            id: 'A1',
            title: 'Screen ratio',
            severity: 'gate',
            evidence: ['qa/acceptance-readings.json'],
            checks: [
              {
                metric: 'screenRatio',
                label: 'Screen share',
                unit: 'ratio',
                compare: 'min',
                threshold: 0.55
              }
            ]
          }
        ],
        review: [{ id: 'human-1', label: 'Watched end to end' }]
      },
      null,
      2
    )
  )

  const { storage, written } = fakeStorage()
  const ctx: ToolContext = {
    storage,
    root: projectRoot,
    pluginDir: presetRoot,
    now: () => new Date('2026-01-02T03:04:05.000Z')
  }
  return { baseDir, projectRoot, episodeDir, presetRoot, written, ctx }
}

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

test('工具表正好 20 个，命名统一，无 Provider 命名', () => {
  const tools = listTools()
  assert.equal(tools.length, 20)
  assert.deepEqual([...TOOL_NAMES], EXPECTED_TOOL_NAMES)
  for (const tool of tools) {
    assert.match(tool.name, /^video\.[a-z]+\.[a-z]+$/)
    assert.ok(
      !/h3|colab|edge-tts|ffmpeg|openai|heygen|runway|elevenlabs|ziegler|\brv\b/i.test(
        tool.name
      ),
      `tool name must not reference a provider: ${tool.name}`
    )
  }
})

test('每个工具都有说明与 object schema', () => {
  for (const tool of listTools()) {
    assert.ok(tool.title.trim() !== '', `empty title for ${tool.name}`)
    assert.ok(tool.description.trim() !== '', `empty description for ${tool.name}`)
    assert.equal(tool.inputSchema.type, 'object')
    assert.ok(
      typeof tool.inputSchema.properties === 'object' && tool.inputSchema.properties !== null,
      `properties must be an object for ${tool.name}`
    )
  }
})

test('10 个破坏性工具默认 dryRun: true', () => {
  const byName = new Map(listTools().map((tool) => [tool.name, tool]))
  for (const name of DESTRUCTIVE_DRY_RUN_TOOLS) {
    const tool = byName.get(name as (typeof TOOL_NAMES)[number])
    assert.ok(tool !== undefined, `missing destructive tool ${name}`)
    const dryRunSchema = tool.inputSchema.properties.dryRun as
      | { type?: string; default?: boolean }
      | undefined
    assert.ok(dryRunSchema !== undefined, `${name} missing dryRun property`)
    assert.equal(dryRunSchema.type, 'boolean')
    assert.equal(dryRunSchema.default, true)
    assert.equal(tool.annotations.destructiveHint, true)
    assert.equal(tool.annotations.readOnlyHint, false)
  }
})

test('9 个只读工具没有 dryRun，且 readOnlyHint 为 true', () => {
  const byName = new Map(listTools().map((tool) => [tool.name, tool]))
  for (const name of READ_ONLY_TOOLS) {
    const tool = byName.get(name as (typeof TOOL_NAMES)[number])
    assert.ok(tool !== undefined, `missing read-only tool ${name}`)
    assert.ok(!('dryRun' in tool.inputSchema.properties), `${name} must not define dryRun`)
    assert.equal(tool.annotations.readOnlyHint, true)
    assert.equal(tool.annotations.destructiveHint, false)
  }
})

test('video.stage.cancel 没有 dryRun 但有破坏性标注', () => {
  const cancel = listTools().find((tool) => tool.name === 'video.stage.cancel')
  assert.ok(cancel !== undefined, 'missing video.stage.cancel')
  assert.equal(cancel.annotations.destructiveHint, true)
  assert.ok(!('dryRun' in cancel.inputSchema.properties), 'cancel must not define dryRun')
})

test('两个 Dry Run 真的不写磁盘', async () => {
  const { baseDir, projectRoot, episodeDir, ctx } = makeFixture()
  try {
    const clean = await callTool(
      'video.hygiene.clean',
      { slug: 'demo-episode', targets: ['frame-caches'] },
      ctx
    )
    assert.equal(clean.ok, true)
    assert.equal((clean as { dryRun?: boolean }).dryRun, true)
    assert.ok(
      existsSync(join(episodeDir, '.cache', 'frame.txt')),
      'hygiene dry run must not delete .cache/frame.txt'
    )

    const anotherDir = join(projectRoot, 'another-episode')
    const created = await callTool(
      'video.episode.create',
      { title: 'Another', presetId: 'demo-preset', dir: anotherDir },
      ctx
    )
    assert.equal(created.ok, true)
    assert.equal((created as { dryRun?: boolean }).dryRun, true)
    assert.ok(
      !existsSync(join(anotherDir, 'episode.video.json')),
      'episode.create dry run must not write episode.video.json'
    )
  } finally {
    rmSync(baseDir, { recursive: true, force: true })
  }
})

test('video.delivery.publish 缺 as 立即报错、不递增、不落盘', async () => {
  const { baseDir, episodeDir, ctx } = makeFixture()
  try {
    const first = await callTool('video.delivery.publish', { slug: 'demo-episode' }, ctx)
    assert.equal(first.ok, false)
    if (!first.ok) assert.equal(first.error.code, 'as-required')

    const second = await callTool('video.delivery.publish', { slug: 'demo-episode' }, ctx)
    assert.equal(second.ok, false)
    if (!second.ok) assert.equal(second.error.code, 'as-required')

    const entries = readdirSync(join(episodeDir, 'deliveries'))
    assert.ok(
      entries.every((name) => !/^v[0-9]+$/.test(name)),
      `deliveries/ must not contain any vN folder, found: ${entries.join(', ')}`
    )
  } finally {
    rmSync(baseDir, { recursive: true, force: true })
  }
})

test('video.delivery.publish 校验 as 形状', async () => {
  const { baseDir, ctx } = makeFixture()
  try {
    const badNext = await callTool(
      'video.delivery.publish',
      { slug: 'demo-episode', as: 'next' },
      ctx
    )
    assert.equal(badNext.ok, false)
    if (!badNext.ok) assert.equal(badNext.error.code, 'as-invalid')

    const badZero = await callTool(
      'video.delivery.publish',
      { slug: 'demo-episode', as: 'v0' },
      ctx
    )
    assert.equal(badZero.ok, false)
    if (!badZero.ok) assert.equal(badZero.error.code, 'as-invalid')
  } finally {
    rmSync(baseDir, { recursive: true, force: true })
  }
})

test('video.delivery.publish 的 Dry Run 给出 v1 计划且不建目录', async () => {
  const { baseDir, episodeDir, ctx } = makeFixture()
  try {
    const answer = await callTool(
      'video.delivery.publish',
      { slug: 'demo-episode', as: 'v1' },
      ctx
    )
    assert.equal(answer.ok, true)
    assert.equal((answer as { dryRun?: boolean }).dryRun, true)
    const jobs = (answer as { jobs?: Array<{ outputs: string[] }> }).jobs ?? []
    assert.ok(jobs.length > 0, 'publish dry run should return at least one job')
    for (const out of jobs[0].outputs) {
      assert.ok(out.startsWith('deliveries/v1/'), `unexpected output path: ${out}`)
    }
    assert.ok(
      !existsSync(join(episodeDir, 'deliveries', 'v1')),
      'publish dry run must not create deliveries/v1'
    )
  } finally {
    rmSync(baseDir, { recursive: true, force: true })
  }
})

test('真实链：episode.list -> stage.status -> stage.run（Dry Run）', async () => {
  const { baseDir, episodeDir, ctx } = makeFixture()
  try {
    const listed = await callTool('video.episode.list', {}, ctx)
    assert.equal(listed.ok, true)
    const episodes = (listed as { episodes?: Array<{ slug: string }> }).episodes ?? []
    assert.equal(episodes.length, 1)
    assert.equal(episodes[0].slug, 'demo-episode')

    const status = await callTool('video.stage.status', { slug: 'demo-episode' }, ctx)
    assert.equal(status.ok, true)
    const stages = (status as { stages?: Array<{ name: string }> }).stages ?? []
    assert.equal(stages.length, 9)

    const run = await callTool(
      'video.stage.run',
      { slug: 'demo-episode', stage: 'script' },
      ctx
    )
    assert.equal(run.ok, true)
    assert.equal((run as { dryRun?: boolean }).dryRun, true)
    const descriptor = JSON.parse(readFileSync(join(episodeDir, 'episode.video.json'), 'utf8'))
    assert.equal(descriptor.stages.script.state, 'pending')
  } finally {
    rmSync(baseDir, { recursive: true, force: true })
  }
})

test('video.stage.plan 是纯计算，不改动 descriptor', async () => {
  const { baseDir, episodeDir, ctx } = makeFixture()
  try {
    const descriptorPath = join(episodeDir, 'episode.video.json')
    const beforeHash = sha256(readFileSync(descriptorPath, 'utf8'))
    const planned = await callTool(
      'video.stage.plan',
      { slug: 'demo-episode', stage: 'script' },
      ctx
    )
    assert.equal(planned.ok, true)
    const record = planned as { state?: unknown; fingerprint?: unknown }
    assert.ok(
      record.state !== undefined || record.fingerprint !== undefined,
      'stage.plan should return state or fingerprint'
    )
    const afterHash = sha256(readFileSync(descriptorPath, 'utf8'))
    assert.equal(afterHash, beforeHash)
  } finally {
    rmSync(baseDir, { recursive: true, force: true })
  }
})

test('video.stage.status 支持单 Stage', async () => {
  const { baseDir, ctx } = makeFixture()
  try {
    const status = await callTool(
      'video.stage.status',
      { slug: 'demo-episode', stage: 'voice' },
      ctx
    )
    assert.equal(status.ok, true)
    const stages = (status as { stages?: Array<{ name: string }> }).stages ?? []
    assert.equal(stages.length, 1)
    assert.equal(stages[0].name, 'voice')
  } finally {
    rmSync(baseDir, { recursive: true, force: true })
  }
})

test('video.stage.cancel 对 pending Stage 返回 nothing-to-cancel', async () => {
  const { baseDir, ctx } = makeFixture()
  try {
    const cancelled = await callTool(
      'video.stage.cancel',
      { slug: 'demo-episode', stage: 'script' },
      ctx
    )
    assert.equal(cancelled.ok, true)
    assert.equal((cancelled as { state?: string }).state, 'nothing-to-cancel')
  } finally {
    rmSync(baseDir, { recursive: true, force: true })
  }
})

test('video.queue.status 无 queue 时给 Idle 读数', async () => {
  const { baseDir, ctx } = makeFixture()
  try {
    const answer = await callTool('video.queue.status', {}, ctx)
    assert.equal(answer.ok, true)
    const reading = (answer as { reading?: { text?: unknown } }).reading
    assert.ok(reading !== undefined && typeof reading === 'object', 'reading object missing')
    assert.equal(typeof reading.text, 'string')
  } finally {
    rmSync(baseDir, { recursive: true, force: true })
  }
})

test('video.preset.validate 校验合法 preset 与未知键', async () => {
  const { baseDir, ctx } = makeFixture()
  try {
    const validDir = join(baseDir, 'preset-valid')
    mkdirSync(validDir, { recursive: true })
    writeFileSync(
      join(validDir, 'preset.json'),
      JSON.stringify(
        {
          id: 'demo-preset',
          name: 'Demo Preset',
          version: '1.0.0',
          compatible: { plugin: '>=0.1 <1.0', descriptor: [1] },
          providers: { render: { id: 'engine-cli', config: {} } }
        },
        null,
        2
      )
    )
    const validAnswer = await callTool('video.preset.validate', { dir: validDir }, ctx)
    assert.equal(validAnswer.ok, true)
    assert.equal((validAnswer as { valid?: boolean }).valid, true)
    assert.deepEqual((validAnswer as { issues?: unknown[] }).issues, [])

    const badDir = join(baseDir, 'preset-bad')
    mkdirSync(badDir, { recursive: true })
    writeFileSync(
      join(badDir, 'preset.json'),
      JSON.stringify(
        {
          id: 'demo-preset',
          name: 'Demo Preset',
          version: '1.0.0',
          sandbox: true,
          compatible: { plugin: '>=0.1 <1.0', descriptor: [1] },
          providers: { render: { id: 'engine-cli', config: {} } }
        },
        null,
        2
      )
    )
    const badAnswer = await callTool('video.preset.validate', { dir: badDir }, ctx)
    assert.equal(badAnswer.ok, true)
    assert.equal((badAnswer as { valid?: boolean }).valid, false)
    const issues = (badAnswer as { issues?: unknown[] }).issues ?? []
    assert.ok(issues.length > 0, 'unknown key should produce validation issues')
  } finally {
    rmSync(baseDir, { recursive: true, force: true })
  }
})

test('video.review.pull 按 id 升序返回 notes', async () => {
  const { baseDir, ctx } = makeFixture()
  try {
    const answer = await callTool('video.review.pull', { slug: 'demo-episode' }, ctx)
    assert.equal(answer.ok, true)
    const notes = (answer as { notes?: Array<{ id: string }> }).notes
    assert.ok(Array.isArray(notes), 'notes must be an array')
    assert.deepEqual(
      notes.map((note) => note.id),
      ['N001', 'N002']
    )
  } finally {
    rmSync(baseDir, { recursive: true, force: true })
  }
})

test('video.review.claim 的 Dry Run 不写 state.json，非 Dry Run 才写', async () => {
  const { baseDir, episodeDir, ctx } = makeFixture()
  try {
    const statePath = join(episodeDir, 'review', 'state.json')
    const beforeText = readFileSync(statePath, 'utf8')

    const dry = await callTool(
      'video.review.claim',
      { slug: 'demo-episode', noteIds: ['N001'] },
      ctx
    )
    assert.equal(dry.ok, true)
    assert.equal((dry as { dryRun?: boolean }).dryRun, true)
    assert.equal(readFileSync(statePath, 'utf8'), beforeText)

    const real = await callTool(
      'video.review.claim',
      { slug: 'demo-episode', noteIds: ['N001'], dryRun: false },
      ctx
    )
    assert.equal(real.ok, true)
    const parsed = JSON.parse(readFileSync(statePath, 'utf8')) as {
      notes: Array<{ id: string; status: string }>
    }
    const n1 = parsed.notes.find((note) => note.id === 'N001')
    assert.ok(n1 !== undefined, 'N001 missing from state.json')
    assert.equal(n1.status, 'claimed')
  } finally {
    rmSync(baseDir, { recursive: true, force: true })
  }
})

test('video.acceptance.check 的 Dry Run 不记录、非 Dry Run 写入 storage', async () => {
  const { baseDir, written, ctx } = makeFixture()
  try {
    const dry = await callTool('video.acceptance.check', { slug: 'demo-episode' }, ctx)
    assert.equal(dry.ok, true)
    assert.equal((dry as { dryRun?: boolean }).dryRun, true)
    assert.equal(written.has('acceptance.record'), false)

    const real = await callTool(
      'video.acceptance.check',
      { slug: 'demo-episode', dryRun: false },
      ctx
    )
    assert.equal(real.ok, true)
    assert.equal(written.has('acceptance.record'), true)
  } finally {
    rmSync(baseDir, { recursive: true, force: true })
  }
})

test('Resource：5 个，guide/workflow 含六类要素，Episode Resource 可读', async () => {
  const resources = listResources()
  assert.equal(resources.length, 5)
  assert.deepEqual(
    resources.map((item) => item.uri),
    EXPECTED_RESOURCE_URIS
  )

  const { baseDir, ctx } = makeFixture()
  try {
    const guide = await readResource('video://guide/workflow', ctx)
    assert.equal(guide.ok, true)
    if (guide.ok) {
      assert.equal(guide.mimeType, 'text/markdown')
      const requiredTerms = [
        'Stage 顺序',
        'dryRun',
        'blocked',
        'unblockedBy',
        '红线',
        '这是网，不是沙箱',
        'Preset',
        '信任边界',
        'script',
        'voice',
        'lip-sync',
        'render',
        'mix',
        'qa',
        'review',
        'delivery',
        'hygiene',
        'pending',
        'running',
        'succeeded',
        'failed',
        'stale',
        'skipped'
      ]
      for (const term of requiredTerms) {
        assert.ok(guide.text.includes(term), `workflow guide missing term: ${term}`)
      }
    }

    const desc = await readResource('video://episode/demo-episode/descriptor', ctx)
    assert.equal(desc.ok, true)
    if (desc.ok) {
      const parsed = JSON.parse(desc.text) as { slug?: string; schemaVersion?: number }
      assert.equal(parsed.slug, 'demo-episode')
      assert.ok(parsed.schemaVersion !== undefined, 'descriptor missing schemaVersion')
    }

    const status = await readResource('video://episode/demo-episode/status', ctx)
    assert.equal(status.ok, true)
    if (status.ok) {
      const parsed = JSON.parse(status.text) as { stages?: unknown[] }
      assert.ok(Array.isArray(parsed.stages), 'status.stages must be an array')
      assert.equal(parsed.stages.length, 9)
    }

    const notes = await readResource('video://episode/demo-episode/notes', ctx)
    assert.equal(notes.ok, true)
    if (notes.ok) {
      const parsed = JSON.parse(notes.text) as { notes?: unknown[] }
      assert.ok(Array.isArray(parsed.notes), 'notes.notes must be an array')
    }

    const acceptance = await readResource('video://episode/demo-episode/acceptance', ctx)
    assert.equal(typeof acceptance.ok, 'boolean')
  } finally {
    rmSync(baseDir, { recursive: true, force: true })
  }
})

test('未知工具名与未知 Resource 返回对应错误码', async () => {
  const { baseDir, ctx } = makeFixture()
  try {
    const toolAnswer = await callTool('video.nope.nope', {}, ctx)
    assert.equal(toolAnswer.ok, false)
    if (!toolAnswer.ok) assert.equal(toolAnswer.error.code, 'tool-unknown')

    const resourceAnswer = await readResource('video://guide/nope', ctx)
    assert.equal(resourceAnswer.ok, false)
    if (!resourceAnswer.ok) assert.equal(resourceAnswer.error.code, 'resource-unknown')
  } finally {
    rmSync(baseDir, { recursive: true, force: true })
  }
})

test('静态守卫：MCP 工具面里没有 kill/taskkill', () => {
  const srcDir = dirname(fileURLToPath(import.meta.url))
  const text = readFileSync(join(srcDir, 'mcp-tools.ts'), 'utf8')
  assert.ok(!/\bprocess\.kill\s*\(/.test(text), 'no process.kill in mcp-tools.ts')
  assert.ok(!/\btaskkill\b/i.test(text), 'no taskkill in mcp-tools.ts')
  assert.ok(!/\bkill\s*\(/.test(text), 'no kill() in mcp-tools.ts')
})
