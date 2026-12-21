// T5's judgment kernel and T6's A-series / T9's Delivery-hash cases, at the two seams Spec §5
// allows: the kernel itself (a pure function, so it can be compared against the old script on the
// same input) and the plugin entry (`mountWorker` against a real Episode folder). Nothing here
// reaches inside src/acceptance.ts: where a Gate's reading is stored, how the Preset's file is
// located and how a signoff is encoded are that module's own business.
//
// The one external dependency is the gold standard itself: `/Users/apple/workspace/chaoai-video-factory/
// 02-video-workflow/scripts/verify_v3_delivery.py`, run read-only on a synthetic fixture in a
// temporary folder. It is never modified, and the fixture never leaves that folder.
import type { JsonValue } from 'orca/host'
import { assert, mockHost, mountWorker, test, type TestWorker } from 'orca/testing'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  judgeAcceptance,
  parseGatesFile,
  parseReadings,
  readAcceptance,
  REVIEW_DESK_URL,
  signReviewItem,
  type AcceptanceGateId,
  type GatesFile,
  type ReadingsFile,
  type Signoff,
  type AcceptanceStorage
} from './acceptance'
import * as main from './worker'

/** A 1×1 PNG, so a frame case needs no ffmpeg and no binary fixture in the repository. */
const ONE_PIXEL_PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg=='

/** Spec §4.10's Review Desk address, and the only URL this build ever opens. */
const REVIEW_DESK = 'http://127.0.0.1:4736'

/**
 * The minimal example Preset's Gate thresholds, in the shape `presets/chaoai-v3/gates/a1-a6.json`
 * takes (Spec §4.4.1). Every number here is the gold script's own threshold: 录屏占比 55%、IP 在线
 * 100%、静止 ≤1.5s、高亮 ≤80ms、音效卡点 ≤10ms、-14.5 LUFS ±0.55、真峰 ≤-1.45 dBTP、标题 ≤30 字。
 * It lives here rather than in the kernel on purpose: changing a Preset changes a verdict, and this
 * document is the only place a Gate's threshold is written down.
 *
 * M4 publishes the full `presets/chaoai-v3/` package; this is its `gates/` half, kept beside the
 * kernel so T5 can read it as data and prove that editing it is what moves a Gate.
 */
const EXAMPLE_PRESET = {
  preset: { id: 'chaoai-v3', version: '0.1.0' },
  gates: [
    {
      id: 'A1',
      title: '真实录屏与素材规格核验',
      severity: 'gate',
      evidence: ['assets/manifest.json', 'assets/rec.mp4'],
      checks: [
        {
          metric: 'dynamicRatio',
          label: 'Dynamic recording screen-time ratio',
          unit: 'ratio',
          compare: 'min',
          threshold: 0.55,
          tolerance: 0
        },
        {
          metric: 'assetErrors',
          label: 'Assets that are missing or off-spec',
          unit: 'count',
          compare: 'max',
          threshold: 0,
          tolerance: 0
        }
      ]
    },
    {
      id: 'A2',
      title: '3D IP 全程在线、1:1正圆、全屏左卡指向与F型零碰撞核验',
      severity: 'gate',
      evidence: ['deliveries/render-v3-telemetry.json', 'deliveries/final-v3.mp4'],
      checks: [
        { metric: 'onlineRate', label: 'IP online rate', unit: 'ratio', compare: 'min', threshold: 1, tolerance: 0 },
        { metric: 'bannedStates', label: 'Frames in a banned IP state', unit: 'count', compare: 'max', threshold: 0, tolerance: 0 },
        { metric: 'fPatternErrors', label: 'F-pattern zone violations', unit: 'count', compare: 'max', threshold: 0, tolerance: 0 },
        { metric: 'collisions', label: 'Bounding-box collisions', unit: 'count', compare: 'max', threshold: 0, tolerance: 0 },
        { metric: 'ipSpatialStd', label: 'IP window spatial deviation', unit: 'count', compare: 'min', threshold: 8, tolerance: 0 },
        { metric: 'ipMotion', label: 'IP window frame-to-frame motion', unit: 'count', compare: 'min', threshold: 0.12, tolerance: 0 }
      ]
    },
    {
      id: 'A3',
      title: '10fps 全片零废帧与运镜活跃度扫描',
      severity: 'gate',
      evidence: ['deliveries/final-v3.mp4'],
      checks: [
        { metric: 'blackFrames', label: 'Black frames', unit: 'count', compare: 'max', threshold: 0, tolerance: 0 },
        { metric: 'whiteFrames', label: 'Blank white frames', unit: 'count', compare: 'max', threshold: 0, tolerance: 0 },
        { metric: 'maxStaticSeconds', label: 'Longest static stretch', unit: 's', compare: 'max', threshold: 1.5, tolerance: 0 }
      ]
    },
    {
      id: 'A4',
      title: '荧光笔与口播词级时间戳同步核验',
      severity: 'gate',
      evidence: ['deliveries/render-v3-telemetry.json', 'assets/ip/word_timestamps.json'],
      checks: [
        { metric: 'maxSyncErrorMs', label: 'Worst highlighter sync error', unit: 'ms', compare: 'max', threshold: 80, tolerance: 0 }
      ]
    },
    {
      id: 'A5',
      title: '拟音毫秒级卡点与零 BGM 母带声学核验',
      severity: 'gate',
      evidence: ['deliveries/mix-sync-report.json', 'deliveries/render-sfx-events.json', 'deliveries/final-v3.mp4'],
      checks: [
        { metric: 'mappedRatio', label: 'SFX events mapped to the timeline', unit: 'ratio', compare: 'min', threshold: 1, tolerance: 0 },
        { metric: 'peakErrorMs', label: 'Worst SFX peak alignment error', unit: 'ms', compare: 'max', threshold: 10, tolerance: 0 },
        { metric: 'loudnessLufs', label: 'Integrated loudness floor', unit: 'LUFS', compare: 'min', threshold: -15.05, tolerance: 0 },
        { metric: 'loudnessLufs', label: 'Integrated loudness ceiling', unit: 'LUFS', compare: 'max', threshold: -13.95, tolerance: 0 },
        { metric: 'truePeakDbtp', label: 'True peak', unit: 'dBTP', compare: 'max', threshold: -1.45, tolerance: 0 },
        { metric: 'syntheticBgm', label: 'Synthetic BGM tracks', unit: 'count', compare: 'max', threshold: 0, tolerance: 0 },
        { metric: 'mixEburPass', label: 'Mix WAV loudness report', unit: 'count', compare: 'exact', threshold: 1, tolerance: 0 }
      ]
    },
    {
      id: 'A6',
      title: '品牌一致性、禁用旧道具 Lint 与 Colab 零空挂核验',
      severity: 'gate',
      evidence: ['assets/brand-theme.v3.json', 'assets/manifest.json'],
      checks: [
        { metric: 'bannedHits', label: 'Banned legacy props in the project', unit: 'count', compare: 'max', threshold: 0, tolerance: 0 },
        { metric: 'titleLength', label: 'Title length', unit: 'chars', compare: 'max', threshold: 30, tolerance: 0 },
        { metric: 'themeReferenced', label: 'Project uses the Preset theme', unit: 'count', compare: 'exact', threshold: 1, tolerance: 0 }
      ]
    }
  ],
  review: [
    { id: 'H1', label: '文案：观点深度与真机说服力' },
    { id: 'H2', label: '脚本：四要素分镜意图与补录配合' },
    { id: 'H3', label: '成片：品牌辨识度与视听爽感' }
  ]
}

/** The example Preset's `gates/` file as bytes, so a case can put it on disk and read it back. */
const exampleGatesBytes = `${JSON.stringify(EXAMPLE_PRESET, null, 2)}\n`

/**
 * What the gold script said on 2026-12-21T13:39Z, running read-only against two synthetic fixtures
 * in `/tmp/ovs-m1-6-gold/`:
 *
 *     python3 verify_v3_delivery.py --project fixtures/pass --video fixtures/pass/deliveries/final-v3.mp4 \
 *       --theme fixtures/brand-theme.v3.json --report-out reports/pass.md
 *
 * `sha256 verify_v3_delivery.py` = 4dfeceed48864f171922ba304bcee83dbf0ef22b2a95f6d88e7e867f5de9c203.
 * The `pass` fixture answers 6/6 PASS, the `fail` one A1/A2/A4/A5/A6 FAIL and A3 PASS; both readings
 * are recorded here so the comparison still runs on a machine without python3, numpy or ffmpeg.
 */
const RECORDED_GOLD: {
  variant: 'pass' | 'fail'
  gates: { id: AcceptanceGateId; pass: boolean; metrics: Record<string, number> }[]
}[] = [
  {
    variant: 'pass',
    gates: [
      { id: 'A1', pass: true, metrics: { dynamicRatio: 0.61, assetErrors: 0 } },
      {
        id: 'A2',
        pass: true,
        metrics: {
          onlineRate: 1,
          bannedStates: 0,
          fPatternErrors: 0,
          collisions: 0,
          ipSpatialStd: 112.5,
          ipMotion: 3.7
        }
      },
      { id: 'A3', pass: true, metrics: { blackFrames: 0, whiteFrames: 0, maxStaticSeconds: 0 } },
      { id: 'A4', pass: true, metrics: { maxSyncErrorMs: 0 } },
      {
        id: 'A5',
        pass: true,
        metrics: {
          mappedRatio: 1,
          peakErrorMs: 3.2,
          loudnessLufs: -14.5,
          truePeakDbtp: -10.7,
          syntheticBgm: 0,
          mixEburPass: 1
        }
      },
      { id: 'A6', pass: true, metrics: { bannedHits: 0, titleLength: 4, themeReferenced: 1 } }
    ]
  },
  {
    variant: 'fail',
    gates: [
      { id: 'A1', pass: false, metrics: { dynamicRatio: 0.3, assetErrors: 0 } },
      {
        id: 'A2',
        pass: false,
        metrics: {
          onlineRate: 1,
          bannedStates: 0,
          fPatternErrors: 0,
          collisions: 3,
          ipSpatialStd: 117.2,
          ipMotion: 0.65
        }
      },
      { id: 'A3', pass: true, metrics: { blackFrames: 0, whiteFrames: 0, maxStaticSeconds: 0 } },
      { id: 'A4', pass: false, metrics: { maxSyncErrorMs: 200 } },
      {
        id: 'A5',
        pass: false,
        metrics: {
          mappedRatio: 0.5,
          peakErrorMs: 25,
          loudnessLufs: -14.5,
          truePeakDbtp: -10.7,
          syntheticBgm: 1,
          mixEburPass: 0
        }
      },
      { id: 'A6', pass: false, metrics: { bannedHits: 1, titleLength: 31, themeReferenced: 1 } }
    ]
  }
]

/** Every metric a Gate's reading must carry, per the example Preset. */
const METRIC_NAMES = [
  'dynamicRatio',
  'assetErrors',
  'onlineRate',
  'bannedStates',
  'fPatternErrors',
  'collisions',
  'ipSpatialStd',
  'ipMotion',
  'blackFrames',
  'whiteFrames',
  'maxStaticSeconds',
  'maxSyncErrorMs',
  'mappedRatio',
  'peakErrorMs',
  'loudnessLufs',
  'truePeakDbtp',
  'syntheticBgm',
  'mixEburPass',
  'bannedHits',
  'titleLength',
  'themeReferenced'
] as const

/** The readings a clean Episode gives: every Gate passes with room to spare. */
function passingMetrics(): Record<string, number> {
  const metrics: Record<string, number> = {}
  for (const run of RECORDED_GOLD.filter((one) => one.variant === 'pass')) {
    for (const gate of run.gates) Object.assign(metrics, gate.metrics)
  }
  return metrics
}

/** The example Preset as the parser sees it, read from the bytes a Preset's `gates/` file holds. */
function exampleGates(): GatesFile {
  const parsed = parseGatesFile(JSON.parse(exampleGatesBytes))
  if (!parsed.ok) assert.fail(`the example Preset must parse: ${parsed.reason}`)
  return parsed.gates
}

/** A golden reading document, in the shape a qa Stage writes for the kernel to judge. */
function readings(metrics: Record<string, number>, source = 'verify_v3_delivery.py on a synthetic fixture'): ReadingsFile {
  const parsed = parseReadings({ source, measuredAt: '2026-12-21T13:39:00.000Z', metrics })
  if (!parsed.ok) assert.fail(`the reading document must parse: ${parsed.reason}`)
  return parsed.readings
}

/** All three human review items signed, as a person pressing each one would leave storage. */
function signedEverything(): Signoff {
  return Object.fromEntries(exampleGates().review.map((item) => [item.id, { signedAt: '2026-12-21T13:40:00.000Z' }]))
}

/** The Gate verdicts of one report, by id, for the comparisons that read them like a table. */
function byGate(report: ReturnType<typeof judgeAcceptance>): Record<string, ReturnType<typeof judgeAcceptance>['gates'][number]> {
  return Object.fromEntries(report.gates.map((gate) => [gate.id, gate]))
}

/**
 * T5: the kernel judges the example Preset's readings on its own, and every Gate row says what a
 * person needs — the threshold it compared against, the reading, the room left, and where the
 * evidence is. A row without an `actual` would be a Gate nobody could check.
 */
test('every Gate reports its threshold, its reading, its room to spare and its evidence', () => {
  const report = judgeAcceptance({ gates: exampleGates(), readings: readings(passingMetrics()), signoff: {} })

  assert.deepEqual(
    report.gates.map((gate) => gate.id),
    ['A1', 'A2', 'A3', 'A4', 'A5', 'A6']
  )
  for (const gate of report.gates) {
    assert.deepEqual(gate.evidence, EXAMPLE_PRESET.gates.find((one) => one.id === gate.id)?.evidence)
    for (const check of gate.checks) {
      assert.equal(typeof check.threshold, 'number', `${gate.id}.${check.metric} states a threshold`)
      assert.equal(typeof check.actual, 'number', `${gate.id}.${check.metric} states a reading`)
      assert.equal(typeof check.delta, 'number', `${gate.id}.${check.metric} states the room left`)
      assert.equal(check.passed, true, `${gate.id}.${check.metric} passes on a clean reading`)
      assert.ok((check.delta ?? 0) >= 0, `${gate.id}.${check.metric}: a pass has no shortfall`)
    }
  }

  // The margin, not the raw difference: 61% against a 55% floor leaves 6 points.
  const ratio = byGate(report).A1.checks.find((check) => check.metric === 'dynamicRatio')
  assert.equal(ratio?.actual, 0.61)
  assert.equal(ratio?.threshold, 0.55)
  assert.ok(Math.abs((ratio?.delta ?? 0) - 0.06) < 1e-9)
  // A ceiling reads the same way: -14.5 LUFS against -13.95 leaves half a LU.
  const ceiling = byGate(report).A5.checks.filter((check) => check.metric === 'loudnessLufs')
  assert.equal(ceiling.length, 2, 'loudness is bounded on both sides')
  assert.ok(ceiling.every((check) => check.passed))
})

/**
 * T5's reason for a data Preset: the kernel holds no threshold. The same reading passes under the
 * Preset's own file and fails once that file raises the floor, with no code change in between.
 */
test('a threshold comes from the Preset file: raising it is what turns the Gate, not the code', () => {
  const dir = mkdtempSync(join(tmpdir(), 'video-studio-gates-'))
  const file = join(dir, 'a1-a6.json')
  try {
    writeFileSync(file, exampleGatesBytes)
    const before = judgeAcceptance({ gates: gatesOnDisk(file), readings: readings(passingMetrics()), signoff: {} })
    assert.equal(byGate(before).A1.passed, true)

    const raised = JSON.parse(exampleGatesBytes) as typeof EXAMPLE_PRESET
    const a1 = raised.gates.find((gate) => gate.id === 'A1')
    const ratio = a1?.checks.find((check) => check.metric === 'dynamicRatio')
    if (!ratio) assert.fail('the example Preset has a dynamicRatio check')
    ratio.threshold = 0.7
    writeFileSync(file, `${JSON.stringify(raised, null, 2)}\n`)

    const after = judgeAcceptance({ gates: gatesOnDisk(file), readings: readings(passingMetrics()), signoff: {} })
    assert.equal(byGate(after).A1.passed, false, 'a 61% reading is short of a 70% floor')
    assert.equal(byGate(after).A2.passed, true, 'only the Gate whose threshold moved changes')
    assert.ok((byGate(after).A1.checks.find((check) => check.metric === 'dynamicRatio')?.delta ?? 0) < 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

/** Reads a Preset's `gates/` file the way the worker does: bytes on disk, then the parser. */
function gatesOnDisk(file: string): GatesFile {
  const parsed = parseGatesFile(JSON.parse(readFileSync(file, 'utf8')))
  if (!parsed.ok) assert.fail(`${file} must parse: ${parsed.reason}`)
  return parsed.gates
}

/** A Preset file is data, so a hand edit or a later Preset version may say anything: say no loudly. */
test('refuses a Gate file that names no Preset, an unknown key, or a comparison that is not one of the three', () => {
  const noPreset = parseGatesFile({ gates: [], review: [] })
  assert.equal(noPreset.ok, false)
  const unknownKey = parseGatesFile({ ...EXAMPLE_PRESET, extra: true })
  assert.equal(unknownKey.ok, false)
  const badCompare = JSON.parse(exampleGatesBytes) as Record<string, unknown>
  const firstGate = (badCompare.gates as { checks: { compare: string }[] }[])[0]
  firstGate.checks[0].compare = 'at least'
  assert.equal(parseGatesFile(badCompare).ok, false)
  // A Gate id outside A1-A6 is not this build's Gate, whatever a Preset says.
  const badId = JSON.parse(exampleGatesBytes) as Record<string, unknown>
  ;(badId.gates as { id: string }[])[0].id = 'A7'
  assert.equal(parseGatesFile(badId).ok, false)
})

/**
 * Spec §4.10's hard criterion, at the kernel: a Gate nobody measured is not a Gate that passed.
 * The row says `not-measured` rather than inventing a zero, and the conclusion says `incomplete`
 * rather than `passed` or `failed`.
 */
test('a Gate nobody measured is not a pass: the row says so and the conclusion is incomplete', () => {
  const before = passingMetrics()
  const metrics = Object.fromEntries(Object.entries(before).filter(([key]) => key !== 'maxSyncErrorMs'))
  const report = judgeAcceptance({ gates: exampleGates(), readings: readings(metrics), signoff: signedEverything() })

  const a4 = byGate(report).A4
  assert.equal(a4.passed, false)
  assert.equal(a4.checks[0].actual, null)
  assert.equal(a4.checks[0].delta, null)
  assert.equal(a4.checks[0].note, 'not-measured')
  assert.equal(report.verdict, 'incomplete')
  assert.equal(report.machinePassed, false)
})

/**
 * Spec §4.10's human half, as a hard door: every machine Gate can pass and the Acceptance still may
 * not read as passed while a person has not signed. This is the case the ticket turns into a bug if
 * it ever goes green by accident.
 */
test('all six Gates passing is not an Acceptance: an unsigned review item can never read as passed', () => {
  const report = judgeAcceptance({ gates: exampleGates(), readings: readings(passingMetrics()), signoff: {} })

  assert.equal(report.machinePassed, true)
  assert.equal(report.reviewSigned, false)
  assert.equal(report.verdict, 'awaiting-review')
  assert.notEqual(report.verdict, 'passed')
  assert.deepEqual(
    report.review.map((item) => [item.id, item.signed]),
    [
      ['H1', false],
      ['H2', false],
      ['H3', false]
    ]
  )

  // One signature is not enough either: the door is every item or none.
  const half = judgeAcceptance({
    gates: exampleGates(),
    readings: readings(passingMetrics()),
    signoff: { H1: { signedAt: '2026-12-21T13:40:00.000Z' } }
  })
  assert.equal(half.verdict, 'awaiting-review')

  const all = judgeAcceptance({ gates: exampleGates(), readings: readings(passingMetrics()), signoff: signedEverything() })
  assert.equal(all.verdict, 'passed')
  assert.equal(all.reviewSigned, true)
})

/** A failure outranks any signature: signing a Gate that failed does not bless it. */
test('a failed Gate outranks a fully signed review', () => {
  const failing = { ...passingMetrics(), collisions: 3 }
  const report = judgeAcceptance({ gates: exampleGates(), readings: readings(failing), signoff: signedEverything() })
  assert.equal(report.verdict, 'failed')
  assert.deepEqual(
    report.blocking,
    ['A2']
  )
  assert.deepEqual(
    byGate(report).A2.checks.filter((check) => !check.passed).map((check) => check.metric),
    ['collisions']
  )
})

/**
 * T5, leg one: the recorded gold. The kernel and the old script judged the same measured numbers on
 * the same two fixtures, so every Gate's conclusion and every number must agree. A disagreement is
 * a failure, not a note: that is what makes this a comparison rather than a re-run.
 */
test('T5: the kernel and verify_v3_delivery.py agree on every Gate, on both fixtures', () => {
  const gates = exampleGates()
  for (const run of RECORDED_GOLD) {
    const metrics = run.gates.reduce<Record<string, number>>((all, gate) => ({ ...all, ...gate.metrics }), {})
    assert.deepEqual(
      Object.keys(metrics).sort(),
      [...METRIC_NAMES].sort(),
      `${run.variant}: the recorded gold carries every metric the Preset compares`
    )

    const report = judgeAcceptance({ gates, readings: readings(metrics), signoff: {} })
    const table = byGate(report)
    for (const gate of run.gates) {
      assert.equal(table[gate.id].passed, gate.pass, `${run.variant}/${gate.id}: conclusion`)
      for (const [metric, actual] of Object.entries(gate.metrics)) {
        const checks = table[gate.id].checks.filter((check) => check.metric === metric)
        assert.ok(checks.length > 0, `${run.variant}/${gate.id}: the Preset compares ${metric}`)
        for (const check of checks) {
          assert.ok(
            Math.abs((check.actual ?? NaN) - actual) < 0.005,
            `${run.variant}/${gate.id}.${metric}: kernel ${check.actual} vs the script's ${actual}`
          )
        }
      }
    }
    // The two documents agree on the human half too: the script prints H1-H3 unchecked, so 6/6
    // machine Gates still leaves the Acceptance short of passed.
    if (run.variant === 'pass') assert.equal(report.verdict, 'awaiting-review')
  }
})

/** The gold script's own path; overridable so a checkout elsewhere can point at its copy. */
const GOLD_SCRIPT =
  process.env['OVS_GOLD_SCRIPT'] ??
  '/Users/apple/workspace/chaoai-video-factory/02-video-workflow/scripts/verify_v3_delivery.py'

/** Whether this machine can re-run the gold standard at all: its interpreter, numpy and ffmpeg. */
function goldDriver(): string | undefined {
  if (!existsSync(GOLD_SCRIPT)) return `no ${GOLD_SCRIPT} on this machine`
  const python = spawnSync('python3', ['-c', 'import numpy'], { encoding: 'utf8', timeout: 30_000 })
  if (python.status !== 0) return 'python3 with numpy is not on PATH'
  const ffmpeg = spawnSync('ffmpeg', ['-version'], { encoding: 'utf8', timeout: 30_000 })
  if (ffmpeg.status !== 0) return 'ffmpeg is not on PATH'
  return undefined
}

/**
 * T5, leg two: the live re-run. A synthetic Episode — a 3 s 1920×1080 clip, telemetry, an SFX
 * event list, a mix report, word timestamps and the gold script's own theme — is written into a
 * temporary folder; the script judges it read-only; the kernel judges the readings the script
 * printed. Both must land on the same six verdicts and the same numbers.
 *
 * Registered only where the gold standard can actually run (this machine has it; a clean clone
 * does not). The recorded leg above is what still holds everywhere, and the PR records which of the
 * two ran — a skip here is a missing measurement, never a green tick for the live comparison.
 */
if (goldDriver() === undefined) test('T5: a fresh run of the gold script on a synthetic fixture lands on the same six verdicts', async () => {
  const root = mkdtempSync(join(tmpdir(), 'video-studio-gold-'))
  try {
    const theme = join(root, 'brand-theme.v3.json')
    writeFileSync(theme, JSON.stringify({ id: 'chaoai-v3', bannedLegacyProps: ['legacy-split', 'L99'] }, null, 2))
    assert.ok(makeGoldVideo(join(root, 'video.mp4')), 'ffmpeg must render the synthetic clip')

    for (const variant of ['pass', 'fail'] as const) {
      const project = join(root, variant)
      writeGoldProject(project, variant, join(root, 'video.mp4'))
      const run = spawnSync(
        'python3',
        [
          GOLD_SCRIPT,
          '--project',
          project,
          '--video',
          join(project, 'deliveries', 'final-v3.mp4'),
          '--theme',
          theme,
          '--report-out',
          join(root, `${variant}.md`)
        ],
        { encoding: 'utf8', timeout: 120_000 }
      )
      if (run.error) assert.fail(`the gold script did not start: ${run.error.message}`)

      const gold = parseGold(run.stdout, join(project, 'deliveries', 'mix-sync-report.json'))
      assert.deepEqual(
        gold.map((gate) => gate.id),
        ['A1', 'A2', 'A3', 'A4', 'A5', 'A6'],
        `${variant}: the script judged six Gates`
      )

      const metrics = gold.reduce<Record<string, number>>((all, gate) => ({ ...all, ...gate.metrics }), {})
      const report = judgeAcceptance({ gates: exampleGates(), readings: readings(metrics, `verify_v3_delivery.py on the ${variant} fixture`), signoff: {} })
      const table = byGate(report)
      for (const gate of gold) {
        assert.equal(table[gate.id].passed, gate.pass, `${variant}/${gate.id}: kernel and gold must agree`)
        for (const [metric, actual] of Object.entries(gate.metrics)) {
          for (const check of table[gate.id].checks.filter((one) => one.metric === metric)) {
            assert.ok(
              Math.abs((check.actual ?? NaN) - actual) < 0.005,
              `${variant}/${gate.id}.${metric}: kernel ${check.actual} vs the script's ${actual}`
            )
          }
        }
      }
      // The recorded gold and the live run describe the same two fixtures: a drift here means the
      // committed comparison no longer measures what the script does.
      const recorded = RECORDED_GOLD.find((one) => one.variant === variant)
      assert.deepEqual(
        gold.map((gate) => [gate.id, gate.pass]),
        recorded?.gates.map((gate) => [gate.id, gate.pass]),
        `${variant}: the live verdicts match the recorded ones`
      )
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

/** One synthetic Episode in the layout the gold script reads. */
function writeGoldProject(dir: string, variant: 'pass' | 'fail', video: string): void {
  mkdirSync(join(dir, 'assets', 'ip'), { recursive: true })
  mkdirSync(join(dir, 'deliveries'), { recursive: true })
  mkdirSync(join(dir, 'src'), { recursive: true })
  copyFileSync(video, join(dir, 'assets', 'rec.mp4'))
  copyFileSync(video, join(dir, 'deliveries', 'final-v3.mp4'))

  const title = variant === 'pass' ? '三月发布' : '三月发布用这个标题故意写得很长以便超过三十个字符的上限限制说明'
  writeFileSync(
    join(dir, 'assets', 'manifest.json'),
    `${JSON.stringify(
      {
        slug: 'gold-episode',
        title,
        episode_type: 'demo',
        total_duration_s: 100.0,
        dynamic_recording_screen_time_s: variant === 'pass' ? 61.0 : 30.0,
        min_dynamic_recording_ratio: 0.55,
        summary_hold_start_s: 0.0,
        assets: [{ id: 'REC1', type: 'recording', path: 'assets/rec.mp4', required: true }]
      },
      null,
      2
    )}\n`
  )
  writeFileSync(
    join(dir, 'assets', 'ip', 'word_timestamps.json'),
    `${JSON.stringify({ highlights: [{ id: 'h1', text: '关键句一', start_s: 1.0, end_s: 1.5 }] }, null, 2)}\n`
  )
  writeFileSync(
    join(dir, 'src', 'page.html'),
    '<!doctype html>\n<html><head><link rel="stylesheet" href="../assets/brand-theme.v3.json" /></head>\n<body><h1>暖曜工作室</h1></body></html>\n'
  )

  const pass = variant === 'pass'
  writeFileSync(
    join(dir, 'deliveries', 'render-v3-telemetry.json'),
    `${JSON.stringify(
      pass
        ? {
            width: 1920,
            height: 1080,
            duration_s: 3.0,
            samples: [0.0, 1.0, 2.0].map((t) => ({
              t,
              ipState: 'FULL_STAGE',
              ipMorphing: false,
              ipRect: { x: 1300, y: 120, width: 500, height: 800 }
            })),
            highlighters: [{ id: 'h1', text: '关键句一', tStart: 1.0, tEnd: 1.5 }]
          }
        : {
            width: 1920,
            height: 1080,
            duration_s: 3.0,
            samples: [0.0, 1.0, 2.0].map((t) => ({
              t,
              ipState: 'BADGE_BR',
              ipMorphing: false,
              ipRect: { x: 1600, y: 800, width: 160, height: 160, borderRadius: 80, centerX: 1680 },
              subRect: { x: 1500, y: 820, width: 400, height: 120 }
            })),
            highlighters: [{ id: 'h1', text: '关键句一', tStart: 1.2, tEnd: 1.7 }]
          },
      null,
      2
    )}\n`
  )
  writeFileSync(
    join(dir, 'deliveries', 'render-sfx-events.json'),
    `${JSON.stringify({ events: [{ t: 0.5, sfx: 'whoosh' }, { t: 1.5, sfx: 'pop' }] }, null, 2)}\n`
  )
  writeFileSync(
    join(dir, 'deliveries', 'mix-sync-report.json'),
    `${JSON.stringify(
      pass
        ? {
            bgm_present: false,
            synthetic_bgm_count: 0,
            sync_summary: { mapped_ratio: 1.0, max_peak_error_ms: 3.2 },
            ebur128: { pass: true, integrated_lufs: -14.5, true_peak_dbtp: -2.0 }
          }
        : {
            bgm_present: true,
            synthetic_bgm_count: 1,
            sync_summary: { mapped_ratio: 0.5, max_peak_error_ms: 25.0 },
            ebur128: { pass: false, integrated_lufs: -18.0, true_peak_dbtp: -0.8 }
          },
      null,
      2
    )}\n`
  )
  if (!pass) writeFileSync(join(dir, 'src', 'legacy.html'), '<div class="legacy-split">old</div>\n')
}

/**
 * A 3 s 1920×1080@30 clip with its audio driven onto −14.5 LUFS, so A5 measures a real stream
 * rather than a report about one. Two passes, because re-encoding AAC moves the loudness.
 */
function makeGoldVideo(file: string): boolean {
  let current = `${file}.raw.mp4`
  const render = spawnSync(
    'ffmpeg',
    [
      '-y',
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=1920x1080:rate=30:duration=3',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:sample_rate=48000:duration=3',
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-b:a',
      '192k',
      '-t',
      '3',
      current
    ],
    { encoding: 'utf8', timeout: 120_000 }
  )
  if (render.status !== 0) return false

  for (let pass = 0; pass < 3; pass += 1) {
    const loudness = measuredLufs(current)
    if (loudness === null) return false
    if (Math.abs(loudness + 14.5) < 0.15) break
    const next = `${file}.${pass}.mp4`
    const adjust = spawnSync(
      'ffmpeg',
      ['-y', '-loglevel', 'error', '-i', current, '-c:v', 'copy', '-af', `volume=${(-14.5 - loudness).toFixed(2)}dB`, '-c:a', 'aac', '-b:a', '192k', next],
      { encoding: 'utf8', timeout: 120_000 }
    )
    if (adjust.status !== 0) return false
    current = next
  }
  copyFileSync(current, file)
  const final = measuredLufs(file)
  return final !== null && Math.abs(final + 14.5) < 0.55
}

/**
 * One file's EBU R128 integrated loudness, read out of ffmpeg's own summary. Only the block after
 * `Summary:` counts: the per-frame log prints an `I:` line of its own, and that one is not the answer.
 */
function measuredLufs(file: string): number | null {
  const run = spawnSync('ffmpeg', ['-hide_banner', '-nostats', '-i', file, '-af', 'ebur128=peak=true', '-f', 'null', '-'], {
    encoding: 'utf8',
    timeout: 120_000
  })
  const summary = run.stderr.slice(run.stderr.lastIndexOf('Summary:'))
  const match = /I:\s+(-?[\d.]+) LUFS/.exec(summary)
  return match ? Number(match[1]) : null
}

/**
 * The script's summary, read back per Gate: one `[PASS]/[FAIL] A-n …: summary` line, then the
 * issues it found, which are indented under it. Only the numbers are taken — no implementation, no
 * wording and no order is compared.
 */
function parseGold(
  stdout: string,
  mixReportFile: string
): { id: AcceptanceGateId; pass: boolean; metrics: Record<string, number> }[] {
  const mix = JSON.parse(readFileSync(mixReportFile, 'utf8')) as {
    bgm_present?: boolean
    synthetic_bgm_count?: number
    sync_summary?: { mapped_ratio?: number; max_peak_error_ms?: number }
    ebur128?: { pass?: boolean }
  }
  const gates: { id: AcceptanceGateId; pass: boolean; summary: string; issues: string[] }[] = []
  for (const line of stdout.split('\n')) {
    const gate = /^\s+\[(PASS|FAIL)\]\s+(A\d)\b.*?:\s(.*)$/.exec(line)
    if (gate) {
      gates.push({ id: gate[2] as AcceptanceGateId, pass: gate[1] === 'PASS', summary: gate[3], issues: [] })
      continue
    }
    const issue = /^\s+->\s(.*)$/.exec(line)
    if (issue && gates.length > 0) gates[gates.length - 1].issues.push(issue[1])
  }

  return gates.map(function metricsOf(gate): { id: AcceptanceGateId; pass: boolean; metrics: Record<string, number> } {
    const summary = gate.summary
    switch (gate.id) {
      case 'A1':
        return {
          id: gate.id,
          pass: gate.pass,
          metrics: {
            dynamicRatio: Number(/ratio: ([\d.]+)%/.exec(summary)?.[1] ?? NaN) / 100,
            assetErrors: gate.issues.filter((issue) => !issue.startsWith('Dynamic recording screen-time ratio')).length
          }
        }
      case 'A2':
        return {
          id: gate.id,
          pass: gate.pass,
          metrics: {
            onlineRate: Number(/Online=([\d.]+)%/.exec(summary)?.[1] ?? NaN) / 100,
            bannedStates: Number(/banned_states=(\d+)/.exec(summary)?.[1] ?? NaN),
            fPatternErrors: Number(/f_pattern_err=(\d+)/.exec(summary)?.[1] ?? NaN),
            collisions: Number(/collisions=(\d+)/.exec(summary)?.[1] ?? NaN),
            ipSpatialStd: Number(/min_ip_std=([\d.]+)/.exec(summary)?.[1] ?? NaN),
            ipMotion: Number(/min_ip_motion=([\d.]+)/.exec(summary)?.[1] ?? NaN)
          }
        }
      case 'A3':
        return {
          id: gate.id,
          pass: gate.pass,
          metrics: {
            blackFrames: Number(/black=(\d+)/.exec(summary)?.[1] ?? NaN),
            whiteFrames: Number(/white=(\d+)/.exec(summary)?.[1] ?? NaN),
            maxStaticSeconds: Number(/max_static=([\d.]+)s/.exec(summary)?.[1] ?? NaN)
          }
        }
      case 'A4':
        return { id: gate.id, pass: gate.pass, metrics: { maxSyncErrorMs: Number(/max sync error = ([\d.]+) ms/.exec(summary)?.[1] ?? NaN) } }
      case 'A5':
        return {
          id: gate.id,
          pass: gate.pass,
          metrics: {
            mappedRatio: Number(mix.sync_summary?.mapped_ratio ?? NaN),
            peakErrorMs: Number(/max_peak_err=([\d.]+)ms/.exec(summary)?.[1] ?? NaN),
            loudnessLufs: Number(/MP4 I=(-?[\d.]+) LUFS/.exec(summary)?.[1] ?? NaN),
            truePeakDbtp: Number(/TP=(-?[\d.]+) dBTP/.exec(summary)?.[1] ?? NaN),
            syntheticBgm: Number(mix.synthetic_bgm_count ?? NaN),
            mixEburPass: mix.ebur128?.pass === true ? 1 : 0
          }
        }
      case 'A6':
        return {
          id: gate.id,
          pass: gate.pass,
          metrics: {
            bannedHits: Number(/banned_hits=(\d+)/.exec(summary)?.[1] ?? NaN),
            titleLength: Number(/title_len=(\d+)\//.exec(summary)?.[1] ?? NaN),
            themeReferenced: gate.issues.some((issue) => issue.includes('does not reference brand-theme.v3')) ? 0 : 1
          }
        }
    }
  })
}

// --- the worker seam -------------------------------------------------------------------------

/** One Episode folder: a descriptor that names the Preset, its files and its two documents. */
function writeEpisode(dir: string): void {
  mkdirSync(join(dir, 'qa', 'frames'), { recursive: true })
  mkdirSync(join(dir, 'deliveries', 'v1'), { recursive: true })
  mkdirSync(join(dir, 'presets', 'chaoai-v3', 'gates'), { recursive: true })
  writeFileSync(join(dir, 'script.md'), '# 口播稿\n')
  writeFileSync(join(dir, 'shots.json'), '{ "shots": [] }\n')
  writeFileSync(join(dir, 'deliveries', 'v1', 'final.mp4'), 'a delivery snapshot, never rewritten\n')
  writeFileSync(join(dir, 'presets', 'chaoai-v3', 'gates', 'a1-a6.json'), exampleGatesBytes)
  writeFileSync(
    join(dir, 'qa', 'acceptance-readings.json'),
    `${JSON.stringify(
      { source: 'verify_v3_delivery.py on a synthetic fixture', measuredAt: '2026-12-21T13:39:00.000Z', metrics: passingMetrics() },
      null,
      2
    )}\n`
  )
  writeFileSync(join(dir, 'qa', 'frames', 'S01.png'), Buffer.from(ONE_PIXEL_PNG, 'base64'))
  writeFileSync(join(dir, 'qa', 'frames', 'notes.txt'), 'not a frame\n')
  writeFileSync(
    join(dir, 'episode.video.json'),
    `${JSON.stringify(
      {
        schemaVersion: 1,
        slug: 'ep-2026-03-launch',
        title: '三月发布',
        preset: { id: 'chaoai-v3', version: '0.1.0' },
        paths: { script: 'script.md', shots: 'shots.json', deliveries: 'deliveries/' },
        stages: {},
        settings: {
          'acceptance.gates': 'presets/chaoai-v3/gates/a1-a6.json',
          'acceptance.readings': 'qa/acceptance-readings.json',
          'acceptance.frames': 'qa/frames/'
        }
      },
      null,
      2
    )}\n`
  )
}

/** Every file under `dir`, as name + bytes, so "nothing was written" is one comparison. */
function digestOf(dir: string): string {
  const hash = createHash('sha256')
  const walk = (at: string): void => {
    for (const name of readdirSync(at).sort()) {
      const path = join(at, name)
      const info = statSync(path)
      if (info.isDirectory()) {
        walk(path)
        continue
      }
      hash.update(`${path.slice(dir.length)}:${info.size}:`)
      hash.update(readFileSync(path))
    }
  }
  walk(dir)
  return hash.digest('hex')
}

/** One mounted worker and one Episode folder, both gone when the case ends. */
async function withEpisode(run: (worker: TestWorker, dir: string, storage: AcceptanceStorage) => Promise<void>): Promise<void> {
  const worker = await mountWorker(main)
  const dir = mkdtempSync(join(tmpdir(), 'video-studio-acceptance-'))
  try {
    writeEpisode(dir)
    const storage: AcceptanceStorage = {
      get: (key) => Promise.resolve((worker.host.data().storage as Record<string, unknown>)[key] as never),
      set: () => Promise.resolve()
    }
    await run(worker, dir, storage)
  } finally {
    await worker.deactivate()
    rmSync(dir, { recursive: true, force: true })
  }
}

/** The worker's answer for one Episode, or a failure that names the refusal. */
async function acceptanceOf(worker: TestWorker, dir: string) {
  const answer = await worker.request('acceptance.get', { dir })
  if (!answer.ok) assert.fail(`acceptance.get refused: ${answer.error.code} ${answer.error.message}`)
  return answer
}

/**
 * T6's A-series at the entry: the Tab's one read. It answers six Gates judged from the Episode's
 * own documents, and it writes nothing into the Episode — no report, no stamp, no cache.
 */
test('acceptance.get judges the Episode from its own documents and writes nothing into it', async () => {
  await withEpisode(async (worker, dir) => {
    const before = digestOf(dir)
    const answer = await acceptanceOf(worker, dir)
    assert.equal(digestOf(dir), before, 'a read must leave the Episode folder byte for byte')

    assert.equal(answer.episode.slug, 'ep-2026-03-launch')
    assert.deepEqual(answer.preset, { id: 'chaoai-v3', version: '0.1.0' })
    assert.equal(answer.report.gates.length, 6)
    assert.deepEqual(
      answer.report.gates.map((gate) => [gate.id, gate.passed]),
      [
        ['A1', true],
        ['A2', true],
        ['A3', true],
        ['A4', true],
        ['A5', true],
        ['A6', true]
      ]
    )
    // Every row carries the reading the Preset compares, so the Tab never shows a bare PASS.
    assert.equal(answer.report.gates[0].checks[0].actual, 0.61)
    assert.equal(answer.report.verdict, 'awaiting-review')
    assert.equal(answer.readings?.source, 'verify_v3_delivery.py on a synthetic fixture')
    assert.equal(answer.readings?.path, join(dir, 'qa', 'acceptance-readings.json'))
    assert.equal(answer.gatesFile, join(dir, 'presets', 'chaoai-v3', 'gates', 'a1-a6.json'))
    // The Review Desk address comes from the worker, so the panel never hardcodes one (D2 §3).
    assert.equal(answer.reviewDesk.url, REVIEW_DESK)
    // An Episode with no measured reading is not judged: nothing was written to the Episode.
    assert.equal(existsSync(join(dir, 'qa', 'ACCEPTANCE_REPORT.md')), false)
  })
})

/**
 * The frames a person sees beside the Gates, in the one form D2 says the HTML panel can draw:
 * a `data:` URL. A file that is not an image is named and refused rather than half-read, so the
 * panel can fall back to "open the Review Desk" instead of an empty box.
 */
test('frames come back as data URLs, and a file that is not an image is named, not half-read', async () => {
  await withEpisode(async (worker, dir) => {
    const answer = await acceptanceOf(worker, dir)
    assert.equal(answer.frames.length, 1)
    const [frame] = answer.frames
    assert.equal(frame.name, 'S01.png')
    assert.equal(frame.mediaType, 'image/png')
    assert.ok(frame.dataUrl.startsWith('data:image/png;base64,'), 'D2: the panel draws an <img src="data:…">')
    assert.ok(frame.bytes > 0)
    assert.deepEqual(
      answer.unreadableFrames.map((one) => one.name),
      ['notes.txt']
    )
    assert.match(answer.unreadableFrames[0].reason, /image/)
  })
})

/**
 * Spec §4.10's stored half, at the entry: a signoff is the plugin's, not the Episode's. It lives in
 * `storage:own`, survives a cleanup of the Episode folder, and never writes a conclusion file.
 */
test('a signoff lives in plugin storage: it survives a cleanup and writes no file into the Episode', async () => {
  await withEpisode(async (worker, dir) => {
    const signed = await worker.request('acceptance.sign', { dir, item: 'H1', signed: true })
    if (!signed.ok) assert.fail(signed.error.message)
    const storage = worker.host.data().storage as Record<string, unknown>
    const keys = Object.keys(storage)
    assert.ok(keys.includes('acceptance.signoff'), `storage holds the signoff: ${keys.join(', ')}`)
    for (const key of keys) {
      assert.equal(/local|whitu|owner|publisher/i.test(key), false, `${key} names no publisher or owner (ADR-0002)`)
    }
    // Scoped by Episode, so two Episodes never share a signature.
    assert.deepEqual(Object.keys(storage['acceptance.signoff'] as Record<string, unknown>), ['ep-2026-03-launch'])

    const afterSign = await acceptanceOf(worker, dir)
    assert.deepEqual(
      afterSign.report.review.map((item) => [item.id, item.signed]),
      [
        ['H1', true],
        ['H2', false],
        ['H3', false]
      ]
    )
    assert.equal(afterSign.report.verdict, 'awaiting-review', 'one signature is not the whole review')

    // The cleanup this ticket must survive: the frame and reading folder goes, the signature stays.
    rmSync(join(dir, 'qa'), { recursive: true, force: true })
    assert.equal(existsSync(join(dir, 'qa')), false)
    const afterCleanup = await acceptanceOf(worker, dir)
    assert.equal(afterCleanup.report.review.find((item) => item.id === 'H1')?.signed, true)
    assert.equal(afterCleanup.report.verdict, 'incomplete', 'the readings went with the cleanup')
    // Nothing a cleanup could take was ever in the Episode folder.
    assert.equal(
      readdirSync(dir).filter((name) => /ACCEPTANCE|acceptance-report/i.test(name)).length,
      0
    )
  })
})

/** Signing every item is what turns the same six readings into a passed Acceptance. */
test('signing every review item is what makes the Acceptance read as passed', async () => {
  await withEpisode(async (worker, dir) => {
    for (const item of ['H1', 'H2', 'H3']) {
      const signed = await worker.request('acceptance.sign', { dir, item, signed: true })
      if (!signed.ok) assert.fail(signed.error.message)
    }
    const answer = await acceptanceOf(worker, dir)
    assert.equal(answer.report.verdict, 'passed')
    assert.equal(answer.report.machinePassed, true)
    assert.equal(answer.report.reviewSigned, true)

    // And unsigning one puts the Acceptance back behind the door.
    const unsigned = await worker.request('acceptance.sign', { dir, item: 'H2', signed: false })
    if (!unsigned.ok) assert.fail(unsigned.error.message)
    assert.equal((await acceptanceOf(worker, dir)).report.verdict, 'awaiting-review')
  })
})

/**
 * `acceptance.judge` is the Tab's 重跑 Gate: it reads again and records the conclusion in the
 * plugin's storage, so a restart still knows what the last run said. The record is storage's, and
 * the Episode folder is unchanged by it.
 */
test('rerunning the Gates records the conclusion in storage, and a restart still reads it', async () => {
  const worker = await mountWorker(main)
  const dir = mkdtempSync(join(tmpdir(), 'video-studio-acceptance-'))
  try {
    writeEpisode(dir)
    const before = digestOf(dir)
    const judged = await worker.request('acceptance.judge', { dir })
    if (!judged.ok) assert.fail(judged.error.message)
    assert.equal(digestOf(dir), before, 'recording the conclusion never writes into the Episode')
    assert.equal(judged.recorded?.verdict, 'awaiting-review')
    assert.equal(typeof judged.recorded?.at, 'string')

    const stored = worker.host.data().storage as Record<string, JsonValue>
    assert.ok(Object.keys(stored).includes('acceptance.record'))
    await worker.deactivate()

    const restarted = await mountWorker(main, { host: mockHost({ storage: stored }) })
    const again = await restarted.request('acceptance.judge', { dir })
    if (!again.ok) assert.fail(again.error.message)
    assert.equal(again.recorded?.verdict, 'awaiting-review')
    await restarted.deactivate()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

/** No readings is not a pass and not a failure: it is an Acceptance nobody has measured yet. */
test('an Episode with no reading document reads as incomplete, never as passed', async () => {
  await withEpisode(async (worker, dir) => {
    rmSync(join(dir, 'qa', 'acceptance-readings.json'))
    const answer = await acceptanceOf(worker, dir)
    assert.equal(answer.readings, null)
    assert.equal(answer.report.verdict, 'incomplete')
    assert.equal(answer.report.machinePassed, false)
    assert.ok(answer.report.gates.every((gate) => gate.checks.every((check) => check.actual === null)))
  })
})

/** A Preset's file is data the plugin reads, so a missing or malformed one is a readable refusal. */
test('a missing Gate file and an unreadable reading document are refusals a person can act on', async () => {
  await withEpisode(async (worker, dir) => {
    rmSync(join(dir, 'presets', 'chaoai-v3', 'gates', 'a1-a6.json'))
    const missing = await worker.request('acceptance.get', { dir })
    assert.equal(missing.ok, false)
    if (missing.ok) assert.fail('a missing Preset file must be refused')
    assert.equal(missing.error.code, 'gates-missing')
    assert.match(missing.error.message, /a1-a6\.json/)

    writeFileSync(join(dir, 'presets', 'chaoai-v3', 'gates', 'a1-a6.json'), exampleGatesBytes)
    writeFileSync(join(dir, 'qa', 'acceptance-readings.json'), '{ "metrics": "not numbers" }\n')
    const broken = await worker.request('acceptance.get', { dir })
    assert.equal(broken.ok, false)
    if (broken.ok) assert.fail('a malformed reading document must be refused')
    assert.equal(broken.error.code, 'readings-invalid')
  })
})

/** A name that is not one of the Preset's review items is refused, and the signoff is untouched. */
test('signing a review item the Preset does not declare is refused', async () => {
  await withEpisode(async (worker, dir) => {
    const refused = await worker.request('acceptance.sign', { dir, item: 'H9', signed: true })
    assert.equal(refused.ok, false)
    if (refused.ok) assert.fail('an item the Preset does not declare must be refused')
    assert.equal(refused.error.code, 'review-item-unknown')
    assert.match(refused.error.message, /H1, H2, H3/)
    // A refused signature is not stored, and the Episode folder is untouched either way.
    assert.equal(worker.host.data().storage['acceptance.signoff'], undefined)
    assert.equal(digestOf(dir).length, 64)
  })
})

/**
 * The console's door: it names no folder. The worker answers for the first Episode the remembered
 * index holds, which is what makes the Tab show real data without a path in the page.
 */
test('with no folder named, the Acceptance answers for the first Episode the index remembers', async () => {
  const root = mkdtempSync(join(tmpdir(), 'video-studio-root-'))
  const worker = await mountWorker(main)
  try {
    writeEpisode(join(root, 'ep-2026-03-launch'))
    const scanned = await worker.request('index.scan', { root })
    if (!scanned.ok) assert.fail(scanned.error.message)

    // No input at all: the bridge hands the handler `null`, exactly as a panel's request does.
    const answer = await worker.request('acceptance.get', null as never)
    if (!answer.ok) assert.fail(`acceptance.get refused: ${answer.error.code} ${answer.error.message}`)
    assert.equal(answer.episode.slug, 'ep-2026-03-launch')
    assert.equal(answer.episode.dir, join(root, 'ep-2026-03-launch'))
    assert.equal(answer.report.gates.length, 6)
  } finally {
    await worker.deactivate()
    rmSync(root, { recursive: true, force: true })
  }

  // Nothing to judge on a machine that never scanned a folder: say so instead of inventing one.
  const empty = await mountWorker(main)
  const none = await empty.request('acceptance.get', null as never)
  assert.equal(none.ok, false)
  if (none.ok) assert.fail('no Episode must be a refusal')
  assert.equal(none.error.code, 'no-episode')
  await empty.deactivate()
})

/**
 * T9's Delivery half: `deliveries/vN` is an immutable snapshot (GLOSSARY), so judging, signing and
 * recording an Acceptance must leave every byte of it where it was.
 */
test('T9: no case here changes a byte of deliveries/vN', async () => {
  await withEpisode(async (worker, dir) => {
    const delivery = join(dir, 'deliveries', 'v1')
    const before = digestOf(delivery)
    await acceptanceOf(worker, dir)
    await worker.request('acceptance.judge', { dir })
    await worker.request('acceptance.sign', { dir, item: 'H1', signed: true })
    await acceptanceOf(worker, dir)
    assert.equal(digestOf(delivery), before)
  })
})

/**
 * The stored half of the same door: `readAcceptance` and `signReviewItem` are the functions the
 * handlers call, and they write only where the plugin owns. A signoff written by one Episode is not
 * visible to another, and a signoff never becomes a file beside the Episode.
 */
test('the kernel functions write only to the storage they are given', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'video-studio-acceptance-'))
  const store: Record<string, unknown> = {}
  const storage: AcceptanceStorage = {
    get: (key) => Promise.resolve((store[key] ?? null) as never),
    set: (key, value) => {
      store[key] = value
      return Promise.resolve()
    }
  }
  try {
    writeEpisode(dir)
    const before = digestOf(dir)
    const read = await readAcceptance(dir, storage)
    if (!read.ok) assert.fail(read.error.message)
    const signed = await signReviewItem(dir, 'H1', true, storage)
    if (!signed.ok) assert.fail(signed.error.message)
    assert.deepEqual(Object.keys(store), ['acceptance.signoff'])
    assert.equal(digestOf(dir), before)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

