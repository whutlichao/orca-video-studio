import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, test } from 'orca/testing'
import {
  planAvatarGpu,
  probeAvatarGpu,
  runAvatarGpu,
  type AvatarGpuJob
} from './avatar-gpu.ts'
import {
  backoffSlice,
  createLaunchdRunner,
  LAUNCHD_MAX_SLICE_MS,
  renderLaunchdPlist,
  waitWithSlices,
  type LaunchdExec,
  type LaunchdJob,
  type LaunchdRunner
} from './launchd-runner.ts'

function makeTempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix))
}

function makeEpisodeDir(root: string): string {
  const dir = join(root, 'demo-episode')
  mkdirSync(dir, { recursive: true })
  writeFileSync(
    join(dir, 'episode.video.json'),
    JSON.stringify(
      {
        schemaVersion: 1,
        slug: 'demo-episode',
        title: 'Demo Episode',
        preset: { id: 'demo-preset', version: '1.0.0' },
        paths: {
          script: 'script.md',
          shots: 'shots.json',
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
        settings: {}
      },
      null,
      2
    )
  )
  writeFileSync(
    join(dir, 'shots.json'),
    JSON.stringify(
      [
        { id: 'S01', from: 0, to: 3 },
        { id: 'S02', from: 3, to: 6 }
      ],
      null,
      2
    )
  )
  return dir
}

test('renderLaunchdPlist 带 KeepAlive=SuccessfulExit:false', () => {
  const xml = renderLaunchdPlist({
    label: 'local.video-studio.test',
    program: '/bin/sh',
    args: ['-c', 'echo hi'],
    cwd: '/tmp',
    stdout: '/tmp/out.log',
    stderr: '/tmp/err.log'
  })
  assert.ok(xml.includes('<key>Label</key>'), 'missing Label key')
  assert.ok(xml.includes('local.video-studio.test'), 'missing label value')
  assert.ok(xml.includes('<key>KeepAlive</key>'), 'missing KeepAlive key')
  assert.ok(xml.includes('<key>SuccessfulExit</key>'), 'missing SuccessfulExit key')
  assert.ok(xml.includes('<false/>'), 'missing <false/> under SuccessfulExit')
  assert.ok(xml.includes('<key>StandardOutPath</key>'), 'missing StandardOutPath key')
  assert.ok(xml.includes('echo hi'), 'missing command argument')
})

test('launchd start 写 plist 并执行 bootstrap', async () => {
  const dir = makeTempDir('video-studio-launchd-start-')
  try {
    const plistDir = join(dir, 'plists')
    mkdirSync(plistDir, { recursive: true })
    const calls: Array<{ program: string; args: string[] }> = []
    const recorder: LaunchdExec = (program, args) => {
      calls.push({ program, args })
      return { status: 0, stdout: '' }
    }
    const runner = createLaunchdRunner({ exec: recorder, plistDir })
    const job: LaunchdJob = {
      id: 'avatar-gpu.1',
      label: 'local.video-studio.avatar-gpu.s01',
      program: '/bin/sh',
      args: ['-c', 'echo ok'],
      cwd: dir,
      outputs: ['lip-sync/S01.mp4']
    }
    const handle = await runner.start(job)
    assert.equal(handle.tier, 'launchd')
    assert.ok(existsSync(handle.plistPath), 'plist file was not written')
    const writtenXml = readFileSync(handle.plistPath, 'utf8')
    assert.ok(writtenXml.includes('KeepAlive'), 'written plist missing KeepAlive')
    const bootstrapCall = calls.find(
      (call) => call.program === 'launchctl' && call.args[0] === 'bootstrap'
    )
    assert.ok(bootstrapCall !== undefined, 'launchctl bootstrap was not called')
    assert.ok(
      bootstrapCall.args[1].startsWith('gui/'),
      `expected bootstrap domain to start with gui/, got ${bootstrapCall.args[1]}`
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('shell stub 模拟 KeepAlive 拉起成功（exit 4 -> pending, exit 0 -> succeeded）', async () => {
  const dir = makeTempDir('video-studio-keepalive-')
  try {
    const plistDir = join(dir, 'plists')
    mkdirSync(plistDir, { recursive: true })
    const stub = join(dir, 'stub.sh')
    writeFileSync(
      stub,
      [
        '#!/bin/sh',
        'count=$(cat "$1/run.count" 2>/dev/null || echo 0)',
        'count=$((count + 1))',
        'echo "$count" > "$1/run.count"',
        'if [ "$count" -lt 2 ]; then exit 4; fi',
        'exit 0'
      ].join('\n') + '\n'
    )
    chmodSync(stub, 0o755)

    const fake: LaunchdExec = (program, args) => {
      if (program === 'launchctl' && args[0] === 'print') {
        const result = spawnSync('sh', [stub, dir], { encoding: 'utf8' })
        return {
          status: 0,
          stdout: `state = exited\n\tlast exit status = ${String(result.status)}\n`
        }
      }
      return { status: 0, stdout: '' }
    }

    const runner = createLaunchdRunner({ exec: fake, plistDir })
    const handle = await runner.start({
      id: 'avatar-gpu.keepalive',
      label: 'local.video-studio.keepalive.demo',
      program: 'sh',
      args: [stub, dir],
      cwd: dir,
      outputs: ['lip-sync/S01.mp4']
    })

    const first = await runner.poll(handle)
    assert.equal(first.phase, 'pending')

    const second = await runner.poll(handle)
    assert.equal(second.phase, 'succeeded')
    assert.equal(second.exitCode, 0)

    assert.equal(readFileSync(join(dir, 'run.count'), 'utf8').trim(), '2')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('等宽退避：单片不超过 20 s、累计用单调时钟', async () => {
  assert.equal(backoffSlice(45_000), 20_000)
  assert.equal(backoffSlice(5_000), 5_000)
  assert.equal(backoffSlice(-1), 0)

  let clock = 0
  const slices: number[] = []
  const now = () => clock
  const sleep = async (ms: number) => {
    assert.ok(ms <= LAUNCHD_MAX_SLICE_MS, 'one slice never exceeds 20 s')
    clock += ms
    slices.push(ms)
  }

  const waited = await waitWithSlices(45_000, { now, sleep })
  assert.deepEqual(slices, [20_000, 20_000, 5_000])
  assert.deepEqual(waited.slices, [20_000, 20_000, 5_000])
  assert.ok(waited.elapsedMs >= 45_000, 'elapsedMs should reach totalMs')
})

test('avatar-gpu stub probe 报 Active assignments 与 0.00/hr 且只跑 sessions', async () => {
  const calls: Array<{ program: string; args: string[] }> = []
  const answer = await probeAvatarGpu({
    program: 'colab-cli',
    exec: (program, args) => {
      calls.push({ program, args })
      return {
        status: 0,
        stdout: 'Colab sessions\nActive assignments: 0\nBilling: 0.00/hr\n'
      }
    }
  })

  assert.equal(answer.ok, true)
  if (answer.ok) {
    const text = answer.detail.join('\n')
    assert.ok(text.includes('Active assignments'), 'detail missing Active assignments')
    assert.ok(text.includes('0.00/hr'), 'detail missing 0.00/hr')
    assert.equal(answer.assignments.active, 0)
    assert.ok(answer.assignments.rate.includes('0.00/hr'), 'rate missing 0.00/hr')
  }
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0].args, ['sessions'])
})

test('avatar-gpu probe 在程序起不来时给 remedy，且不启动计费会话', async () => {
  const calls: Array<{ program: string; args: string[] }> = []
  const answer = await probeAvatarGpu({
    program: 'colab-missing',
    exec: (program, args) => {
      calls.push({ program, args })
      return { status: null, stdout: '' }
    }
  })

  assert.equal(answer.ok, false)
  if (!answer.ok) {
    assert.ok(
      answer.remedy.includes('never starts a billable GPU session'),
      'remedy must promise it never starts a billable GPU session'
    )
  }
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0].args, ['sessions'])
})

test('avatar-gpu plan 为每个 Shot 生成一个 launchd Job', async () => {
  const root = makeTempDir('video-studio-gpu-plan-')
  try {
    const dir = makeEpisodeDir(root)
    const plan = await planAvatarGpu({ dir, program: '/opt/avatar/lipsync' })
    assert.equal(plan.ok, true)
    if (plan.ok) {
      assert.equal(plan.tier, 'launchd')
      assert.equal(plan.jobs.length, 2)
      assert.deepEqual(plan.jobs[0].outputs, ['lip-sync/S01.mp4'])
      assert.ok(
        plan.jobs.every((job) => job.port === 'avatar-gpu' && job.stage === 'lip-sync'),
        'every job must belong to avatar-gpu / lip-sync'
      )
      assert.ok(
        plan.gates.some((gate) => gate.id === 'lip-sync.artifacts'),
        'gates must include lip-sync.artifacts'
      )
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('avatar-gpu run 的 Dry Run 不启动 runner 也不计费', async () => {
  const root = makeTempDir('video-studio-gpu-dryrun-')
  try {
    const job: AvatarGpuJob = {
      id: 'avatar-gpu.1',
      port: 'avatar-gpu',
      stage: 'lip-sync',
      label: 'local.video-studio.avatar-gpu.S01',
      program: '/opt/avatar/lipsync',
      args: ['--shot', 'S01'],
      cwd: root,
      outputs: ['lip-sync/S01.mp4']
    }
    const throwingRunner: LaunchdRunner = {
      async start() {
        throw new Error('runner must not be started by a dry run')
      },
      async poll() {
        throw new Error('runner must not be polled by a dry run')
      },
      async cancel() {
        throw new Error('runner must not be cancelled by a dry run')
      },
      async recover() {
        throw new Error('runner must not be recovered by a dry run')
      }
    }

    const answer = await runAvatarGpu({
      job,
      fingerprint: 'fp-demo',
      dryRun: true,
      runner: throwingRunner
    })
    assert.equal(answer.ok, false)
    if (!answer.ok) {
      assert.equal(answer.error.code, 'dry-run')
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('avatar-gpu run 用注入 runner 走通', async () => {
  const root = makeTempDir('video-studio-gpu-run-')
  try {
    const job: AvatarGpuJob = {
      id: 'avatar-gpu.1',
      port: 'avatar-gpu',
      stage: 'lip-sync',
      label: 'local.video-studio.avatar-gpu.S01',
      program: '/opt/avatar/lipsync',
      args: ['--shot', 'S01'],
      cwd: root,
      outputs: ['lip-sync/S01.mp4']
    }
    const fakeRunner: LaunchdRunner = {
      async start(startedJob) {
        return {
          runnerId: 'launchd-demo',
          tier: 'launchd',
          command: 'launchctl kickstart demo',
          outputs: startedJob.outputs,
          cwd: startedJob.cwd,
          startedAt: new Date().toISOString(),
          plistPath: '/tmp/demo.plist'
        }
      },
      async poll() {
        return { phase: 'succeeded', exitCode: 0, tail: ['done'] }
      },
      async cancel() {},
      async recover() {
        return null
      }
    }

    const answer = await runAvatarGpu({
      job,
      fingerprint: 'fp-demo',
      dryRun: false,
      runner: fakeRunner
    })
    assert.equal(answer.ok, true)
    if (answer.ok) {
      assert.equal(answer.result.state, 'succeeded')
      assert.equal(answer.handle.tier, 'launchd')
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
