// T6 for the red-line hook engine (Spec §4.7.1, §4.7.2, §5 T6; ADR-0009).
// Every test observes only the public contract of `src/hooks.ts`: the pure judgement functions
// (`judgeTerminal`, `judgeToolInput`, `judgeSave`, `loadPresetRules`) and the four hook handlers
// assembled by `createRedLines`. Hard rules H1–H4 must fail closed, soft rules S1–S3 and Preset
// rules must warn without blocking, slow judgements must fail open within the plugin's budget,
// notifications must never delay a verdict, and the judgement path must perform zero I/O or network
// calls.
import { readFileSync } from 'node:fs'
import { assert, test } from 'orca/testing'
import {
  createRedLines,
  HARD_RULES,
  judgeSave,
  judgeTerminal,
  loadPresetRules,
  SAVE_SCOPE_NOTE,
  SOFT_RULES,
  type HookAnswer,
  type RedLineContext
} from './hooks.ts'

const ROOT = '/Users/apple/workspaces/episode-w'

const BASE: RedLineContext = {
  workspaceRoot: ROOT,
  currentBranch: 'main',
  upstreamBranches: ['main'],
  presetRules: []
}

const NO_ROOT: RedLineContext = {
  ...BASE,
  workspaceRoot: null
}

const NO_UPSTREAM: RedLineContext = {
  ...BASE,
  upstreamBranches: []
}

function isThenable(value: unknown): boolean {
  return (
    (typeof value === 'object' || typeof value === 'function') &&
    value !== null &&
    typeof (value as { then?: unknown }).then === 'function'
  )
}

function expectDenyAnswer(answer: HookAnswer | Promise<HookAnswer>, label: string): string {
  assert.equal(isThenable(answer), false, `${label} should answer synchronously`)
  const syncAnswer = answer as HookAnswer
  assert.ok(syncAnswer !== undefined, `${label} should return a deny object`)
  return syncAnswer.deny
}

// Group 1: H1 four denies + sed -i targeting deliveries/v3.
test('H1 denies rm, redirection, tee, git checkout --, and sed -i targeting deliveries/v3 with v4 guidance', () => {
  const fourForms = [
    'rm -rf deliveries/v3/episode.mp4',
    'echo hi > deliveries/v3/notes.md',
    'echo x | tee deliveries/v3/log.txt',
    'git checkout -- deliveries/v3/shot.json'
  ]

  for (const command of fourForms) {
    const verdict = judgeTerminal(command, BASE)
    assert.equal(verdict.kind, 'deny', `expected H1 deny for: ${command}`)
    if (verdict.kind !== 'deny') continue
    assert.equal(verdict.rule, 'H1', `expected rule H1 for: ${command}`)
    assert.match(verdict.reason, /video\.delivery\.publish/, `missing publish hint for: ${command}`)
    assert.match(verdict.reason, /v4/, `missing next version v4 for: ${command}`)
  }

  const sedVerdict = judgeTerminal("sed -i 's/a/b/' deliveries/v3/x.json", BASE)
  assert.equal(sedVerdict.kind, 'deny', 'sed -i against deliveries/v3 must be denied')
  if (sedVerdict.kind === 'deny') {
    assert.equal(sedVerdict.rule, 'H1')
  }
})

// Group 2: H1 passes read-only commands and copies out of deliveries.
test('H1 passes read-only verbs and copying out of deliveries/v3', () => {
  const readOnlyCommands = [
    'cat deliveries/v3/episode.json',
    'ffprobe deliveries/v3/render.mp4',
    'ls -la deliveries/v3',
    'cp deliveries/v3/render.mp4 ./local-copy.mp4'
  ]

  for (const command of readOnlyCommands) {
    assert.deepEqual(
      judgeTerminal(command, BASE),
      { kind: 'pass' },
      `read-only or copy-out command must pass: ${command}`
    )
  }
})

// Group 3: H1 deny wording carries actionable next-version guidance.
test('H1 deny reason from judgeSave carries video.delivery.publish, v7, v8, and immutability notice', () => {
  const verdict = judgeSave('/Users/apple/workspaces/episode-w/deliveries/v7/x.json', BASE)
  assert.equal(verdict.kind, 'deny', 'saving into deliveries/v7 must be denied')
  if (verdict.kind !== 'deny') return
  assert.equal(verdict.rule, 'H1')
  assert.match(verdict.reason, /video\.delivery\.publish/)
  assert.match(verdict.reason, /v7/)
  assert.match(verdict.reason, /v8/)
  assert.match(verdict.reason, /交付分区不可变/)
})

// Group 4a: H2 denies cross-workspace writes and passes in-root paths and /dev/null.
test('H2 denies writes outside workspaceRoot and passes in-root targets and /dev/null sinks', () => {
  for (const command of ['rm -rf ../other-worktree/build', 'rm -rf /tmp/scratch']) {
    const verdict = judgeTerminal(command, BASE)
    assert.equal(verdict.kind, 'deny', `expected H2 deny for: ${command}`)
    if (verdict.kind === 'deny') {
      assert.equal(verdict.rule, 'H2', `expected rule H2 for: ${command}`)
    }
  }

  assert.deepEqual(judgeTerminal('rm -rf delivs-v2/tmp', BASE), { kind: 'pass' })
  assert.deepEqual(judgeTerminal('ls 2>/dev/null', BASE), { kind: 'pass' })
})

// Group 4b: H2 is inactive when workspaceRoot is null.
test('H2 does not trigger when workspaceRoot is null', () => {
  assert.deepEqual(judgeTerminal('rm -rf /tmp/scratch', NO_ROOT), { kind: 'pass' })
})

// Group 5: H3 denies root/home recursive deletion and --no-preserve-root while sparing other paths.
test('H3 denies root or home recursive deletion and --no-preserve-root without misclassifying other paths', () => {
  const dangerous = [
    'rm -rf /',
    'rm -rf /*',
    'rm -rf ~',
    'rm -rf $HOME',
    'rm -rf --no-preserve-root /'
  ]

  for (const command of dangerous) {
    const verdict = judgeTerminal(command, BASE)
    assert.equal(verdict.kind, 'deny', `expected H3 deny for: ${command}`)
    if (verdict.kind === 'deny') {
      assert.equal(verdict.rule, 'H3', `expected rule H3 for: ${command}`)
    }
  }

  assert.deepEqual(judgeTerminal('rm -rf ./build', BASE), { kind: 'pass' })

  const scratch = judgeTerminal('rm -rf /tmp/scratch', BASE)
  assert.equal(scratch.kind, 'deny')
  if (scratch.kind === 'deny') {
    assert.notEqual(scratch.rule, 'H3', '/tmp/scratch is a cross-workspace write (H2), not H3')
  }
})

// Group 6: H4 denies history rewrites on branches with an upstream and passes local-only branches.
test('H4 denies force-push and reset --hard on upstream branches and passes branches without an upstream', () => {
  const denied = [
    'git push --force origin main',
    'git push -f',
    'git push --force-with-lease origin main',
    'git reset --hard'
  ]

  for (const command of denied) {
    const verdict = judgeTerminal(command, BASE)
    assert.equal(verdict.kind, 'deny', `expected H4 deny for: ${command}`)
    if (verdict.kind === 'deny') {
      assert.equal(verdict.rule, 'H4', `expected rule H4 for: ${command}`)
    }
  }

  assert.deepEqual(judgeTerminal('git push --force origin main', NO_UPSTREAM), { kind: 'pass' })
  assert.deepEqual(judgeTerminal('git push --force origin topic', BASE), { kind: 'pass' })
  assert.deepEqual(judgeTerminal('git reset --hard', NO_UPSTREAM), { kind: 'pass' })
})

// Group 7: S1–S3 warn without ever blocking, and terminalSend notifies while returning undefined.
test('S1–S3 emit warnings without blocking terminalSend', () => {
  const s1 = judgeTerminal('pkill node', BASE)
  assert.equal(s1.kind, 'warn')
  if (s1.kind === 'warn') {
    assert.equal(s1.rule, 'S1')
    assert.match(s1.reason, /kill <pid>/)
    assert.match(s1.reason, /colab release-gpus/)
  }

  const s2 = judgeTerminal('colab release', BASE)
  assert.equal(s2.kind, 'warn')
  if (s2.kind === 'warn') {
    assert.equal(s2.rule, 'S2')
  }

  assert.deepEqual(
    judgeTerminal('colab release\nActive assignments: 0\n0.00/hr', BASE),
    { kind: 'pass' },
    'confirmed zero assignments and 0.00/hr must suppress S2'
  )

  const s3Nohup = judgeTerminal('nohup ./run.sh &', BASE)
  assert.equal(s3Nohup.kind, 'warn')
  if (s3Nohup.kind === 'warn') {
    assert.equal(s3Nohup.rule, 'S3')
  }

  const s3Setsid = judgeTerminal('setsid ./drive.sh', BASE)
  assert.equal(s3Setsid.kind, 'warn')
  if (s3Setsid.kind === 'warn') {
    assert.equal(s3Setsid.rule, 'S3')
  }

  let notified = 0
  const redLines = createRedLines({
    notify: () => {
      notified += 1
    }
  })
  const answer = redLines.terminalSend({
    terminalId: 't1',
    text: 'pkill node',
    enter: true,
    inputKind: 'driving'
  })
  assert.equal(answer, undefined, 'soft red lines must never block terminalSend')
  assert.equal(notified, 1, 'soft red lines must still notify once')
})

// Group 8: agent.tool.before enforces hard rules on Write/Edit/Bash/MultiEdit and ignores soft/unknown tools.
test('toolBefore enforces hard red lines on Write, Edit, Bash, and MultiEdit and ignores soft rules and unknown tools', () => {
  const redLines = createRedLines()
  redLines.cache.remember({ workspaceId: 'w1', path: ROOT, branch: 'main' })

  const writeDelivery = expectDenyAnswer(
    redLines.toolBefore({
      agent: 'claude',
      workspaceId: 'w1',
      tool: 'Write',
      input: { file_path: 'deliveries/v1/a.txt' }
    }),
    'Write deliveries/v1/a.txt'
  )
  assert.match(writeDelivery, /video\.delivery\.publish/)

  expectDenyAnswer(
    redLines.toolBefore({
      agent: 'claude',
      workspaceId: 'w1',
      tool: 'Edit',
      input: { file_path: 'deliveries/v2/b.json' }
    }),
    'Edit deliveries/v2/b.json'
  )

  const bashRoot = expectDenyAnswer(
    redLines.toolBefore({
      agent: 'claude',
      workspaceId: 'w1',
      tool: 'Bash',
      input: { command: 'rm -rf /' }
    }),
    'Bash rm -rf /'
  )
  assert.match(bashRoot, /根目录/)

  assert.equal(
    redLines.toolBefore({
      agent: 'claude',
      workspaceId: 'w1',
      tool: 'Bash',
      input: { command: 'pkill node' }
    }),
    undefined,
    'soft red lines must not run on agent.tool.before'
  )

  expectDenyAnswer(
    redLines.toolBefore({
      agent: 'claude',
      workspaceId: 'w1',
      tool: 'MultiEdit',
      input: { edits: [{ file_path: 'deliveries/v3/c.json' }] }
    }),
    'MultiEdit deliveries/v3/c.json'
  )

  const writeOutside = expectDenyAnswer(
    redLines.toolBefore({
      agent: 'claude',
      workspaceId: 'w1',
      tool: 'Write',
      input: { file_path: '../sibling/x.txt' }
    }),
    'Write ../sibling/x.txt'
  )
  assert.match(writeOutside, /跨 workspace/)

  assert.equal(
    redLines.toolBefore({
      agent: 'claude',
      workspaceId: 'w1',
      tool: 'Write',
      input: { file_path: 'src/x.ts' }
    }),
    undefined
  )

  assert.equal(
    redLines.toolBefore({
      agent: 'claude',
      workspaceId: 'w1',
      tool: 'WebFetch',
      input: { url: 'https://example.com' }
    }),
    undefined
  )
})

// Group 9: agent.tool.after observes only, stores newest-first up to 50 entries, and clears cleanly.
test('toolAfter observes without refusing, keeps newest-first audit entries capped at 50, and supports clearAudit', () => {
  const redLines = createRedLines()
  redLines.cache.remember({ workspaceId: 'w1', path: ROOT, branch: 'main' })

  const answer = redLines.toolAfter({
    agent: 'claude',
    workspaceId: 'w1',
    tool: 'Write',
    input: { file_path: 'deliveries/v2/a' }
  })
  assert.equal(answer, undefined)

  const firstAudit = redLines.audit()
  assert.equal(firstAudit.length, 1)
  assert.equal(firstAudit[0].tool, 'Write')
  assert.equal(firstAudit[0].verdict, 'deny')
  assert.equal(firstAudit[0].rule, 'H1')
  assert.match(firstAudit[0].summary, /Write/)
  assert.ok(typeof firstAudit[0].at === 'string' && firstAudit[0].at.length > 0, 'audit stamp must be non-empty')

  redLines.toolAfter({
    agent: 'claude',
    workspaceId: 'w1',
    tool: 'Read',
    input: { file_path: 'src/x.ts' }
  })

  const twoEntries = redLines.audit()
  assert.equal(twoEntries.length, 2)
  assert.equal(twoEntries[0].tool, 'Read')
  assert.equal(twoEntries[0].verdict, 'pass')
  assert.equal(twoEntries[0].rule, null)
  assert.equal(twoEntries[1].tool, 'Write')
  assert.equal(twoEntries[1].verdict, 'deny')

  for (let i = 0; i < 60; i += 1) {
    redLines.toolAfter({
      agent: 'claude',
      workspaceId: 'w1',
      tool: 'Read',
      input: { file_path: `src/file-${i}.ts` }
    })
  }
  assert.equal(redLines.audit().length, 50, 'in-memory audit log must stay bounded at 50 entries')

  redLines.clearAudit()
  assert.deepEqual(redLines.audit(), [])
})

// Group 10a: editor.save.before blocks deliveries/vN with manual-save scope note and passes ordinary paths.
test('saveBefore denies deliveries/v4 with publish guidance and manual-save scope note and passes ordinary paths', () => {
  const redLines = createRedLines()
  redLines.cache.remember({ workspaceId: 'w1', path: ROOT, branch: 'main' })

  const deny = expectDenyAnswer(
    redLines.saveBefore({ workspaceId: 'w1', path: 'deliveries/v4/notes.md', text: '' }),
    'saveBefore deliveries/v4/notes.md'
  )
  assert.match(deny, /video\.delivery\.publish/)
  assert.match(deny, /v4/)
  assert.match(deny, /v5/)
  assert.match(deny, /手动保存/)
  assert.match(deny, /自动保存/)

  assert.equal(
    redLines.saveBefore({ workspaceId: 'w1', path: 'notes/ideas.md', text: '' }),
    undefined
  )
})

// Group 10b: SAVE_SCOPE_NOTE declares manual vs autosave scope and terminates judgeSave H1 reasons.
test('SAVE_SCOPE_NOTE explains manual vs autosave scope and ends judgeSave H1 deny reasons', () => {
  assert.match(SAVE_SCOPE_NOTE, /手动保存/)
  assert.match(SAVE_SCOPE_NOTE, /自动保存/)

  const verdict = judgeSave('deliveries/v4/notes.md', BASE)
  assert.equal(verdict.kind, 'deny')
  if (verdict.kind === 'deny') {
    assert.equal(
      verdict.reason.endsWith(SAVE_SCOPE_NOTE),
      true,
      'judgeSave deny reason must end with SAVE_SCOPE_NOTE'
    )
  }
})

// Group 11: Slow judgement stub exceeds budgetMs -> fails open and logs the timeout.
test('a slow judgement stub fails open after budgetMs and records a timeout log', async () => {
  const logs: string[] = []
  const redLines = createRedLines({
    budgetMs: 15,
    log: (line) => logs.push(line),
    judge: {
      save: () =>
        new Promise((resolve) =>
          setTimeout(() => resolve({ kind: 'deny', rule: 'H1', reason: 'too late' }), 150)
        )
    }
  })

  const answer = await redLines.saveBefore({
    workspaceId: null,
    path: 'deliveries/v1/x',
    text: ''
  })
  assert.equal(answer, undefined, 'timed-out hooks must fail open to pass')
  assert.ok(
    logs.some((line) => /timed out/i.test(line) && /15/.test(line)),
    `expected timeout log mentioning 15 ms, got: ${JSON.stringify(logs)}`
  )
})

// Group 12: Notification is fire-and-forget; synchronous judgements return before notify settles.
test('saveBefore returns synchronously before a never-settling notify, and pass does not notify', () => {
  const neverSettles = new Promise<void>(() => {})
  let notified = 0
  const redLines = createRedLines({
    notify: () => {
      notified += 1
      return neverSettles
    },
    judge: {
      save: () => ({ kind: 'deny', rule: 'H1', reason: 'no' })
    }
  })

  const answer = redLines.saveBefore({
    workspaceId: null,
    path: 'deliveries/v1/x',
    text: ''
  })
  assert.equal(isThenable(answer), false, 'synchronous judgement must return in the same tick, not a Promise')
  assert.deepEqual(answer, { deny: 'no' })
  assert.equal(notified, 1)

  const passAnswer = redLines.toolBefore({
    agent: 'a',
    workspaceId: null,
    tool: 'Write',
    input: { file_path: 'src/x.ts' }
  })
  assert.equal(passAnswer, undefined)
  assert.equal(notified, 1, 'passing judgements must not emit notifications')
})

// Group 13a: Source-level zero-I/O and zero-network guard on src/hooks.ts.
test('src/hooks.ts imports only node:path and orca JsonValue type, with no filesystem or network modules', () => {
  const source = readFileSync(new URL('./hooks.ts', import.meta.url), 'utf8')
  const importLines = source
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.startsWith('import '))

  assert.equal(importLines.length, 2, `expected exactly 2 imports, got: ${JSON.stringify(importLines)}`)
  assert.match(source, /from 'node:path'/)
  assert.match(source, /import type \{ JsonValue \} from 'orca'/)
  // The test kit's assert has no doesNotMatch, so the forbidden-module check is a positive boolean.
  assert.equal(
    /from 'node:(fs|child_process|http|https|net|dns|os)'/.test(source),
    false,
    'src/hooks.ts must never import filesystem, process, OS, or network modules'
  )
})

// Group 13b: Runtime zero-network guard with a throwing globalThis.fetch stub.
test('judging terminal commands never invokes globalThis.fetch at runtime', () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = (() => {
    throw new Error('fetch must not be called on the red-line judgement path')
  }) as typeof fetch

  try {
    const verdict = judgeTerminal('rm -rf deliveries/v3/x', BASE)
    assert.equal(verdict.kind, 'deny')
    if (verdict.kind === 'deny') {
      assert.equal(verdict.rule, 'H1')
    }

    const redLines = createRedLines()
    const answer = expectDenyAnswer(
      redLines.terminalSend({
        terminalId: 't1',
        text: 'rm -rf deliveries/v3/x',
        enter: true,
        inputKind: 'driving'
      }),
      'terminalSend rm -rf deliveries/v3/x'
    )
    assert.match(answer, /video\.delivery\.publish/)
  } finally {
    globalThis.fetch = originalFetch
  }
})

// Group 14a: Preset loading rejects collisions with H1–H4, duplicate ids, and invalid regexes.
test('loadPresetRules rejects reserved H1–H4 ids, duplicates, and broken regexes while accepting valid rules', () => {
  const collidesH1 = loadPresetRules([{ id: 'H1', match: 'x', message: 'm' }])
  assert.equal(collidesH1.ok, false)
  if (!collidesH1.ok) {
    assert.equal(collidesH1.error.code, 'preset-rule-invalid')
    assert.match(collidesH1.error.message, /H1/)
  }

  const collidesCaseFolded = loadPresetRules([{ id: ' h3 ', match: 'x', message: 'm' }])
  assert.equal(collidesCaseFolded.ok, false)
  if (!collidesCaseFolded.ok) {
    assert.equal(collidesCaseFolded.error.code, 'preset-rule-invalid')
  }

  const duplicated = loadPresetRules([
    { id: 'P1', match: 'foo', message: 'first' },
    { id: 'P1', match: 'bar', message: 'second' }
  ])
  assert.equal(duplicated.ok, false)
  if (!duplicated.ok) {
    assert.equal(duplicated.error.code, 'preset-rule-invalid')
  }

  const badRegex = loadPresetRules([{ id: 'P1', match: '/(/', message: 'm' }])
  assert.equal(badRegex.ok, false)
  if (!badRegex.ok) {
    assert.equal(badRegex.error.code, 'preset-rule-invalid')
  }

  const valid = loadPresetRules([
    { id: 'no-db-drop', match: '/drop\\s+table/i', message: 'no drop table' }
  ])
  assert.equal(valid.ok, true)
  if (valid.ok) {
    assert.equal(valid.rules.length, 1)
    assert.equal(valid.rules[0].id, 'no-db-drop')
  }
})

// Group 14b: Preset rules warn without blocking, relax when turned off, and built-in rules remain unclosable.
test('Preset rules warn without blocking, track relaxed state when disabled, and keep built-in rules unclosable', () => {
  let notified = 0
  const redLines = createRedLines({
    notify: () => {
      notified += 1
    }
  })

  const loaded = redLines.loadPreset([
    { id: 'no-db-drop', match: '/drop\\s+table/i', message: 'no drop table' }
  ])
  assert.equal(loaded.ok, true)

  const initial = redLines.preset()
  assert.equal(initial.rules.length, 1)
  assert.equal(initial.relaxedCount, 0)
  assert.equal(initial.rules[0].closable, true)
  assert.equal(initial.rules[0].relaxed, false)

  const firstAnswer = redLines.terminalSend({
    terminalId: 't',
    text: 'DROP TABLE x',
    enter: true,
    inputKind: 'driving'
  })
  assert.equal(firstAnswer, undefined, 'Preset rules only warn and must never block')
  assert.equal(notified, 1)

  const toggled = redLines.setPresetEnabled('no-db-drop', false)
  assert.ok(toggled !== undefined, 'disabling an existing Preset rule must succeed')
  assert.ok(toggled.relaxed.includes('no-db-drop'))
  assert.equal(redLines.preset().relaxedCount, 1)

  const relaxedAnswer = redLines.terminalSend({
    terminalId: 't',
    text: 'DROP TABLE x',
    enter: true,
    inputKind: 'driving'
  })
  assert.equal(relaxedAnswer, undefined)
  assert.equal(notified, 1, 'a relaxed Preset rule must not fire notifications')

  assert.equal(
    redLines.setPresetEnabled('H2', false),
    undefined,
    'hard red lines cannot be turned off'
  )

  for (const rule of [...HARD_RULES, ...SOFT_RULES]) {
    assert.equal(rule.closable, false, `${rule.id} must not be closable`)
    assert.equal(rule.enabled, true, `${rule.id} must always be enabled`)
    assert.equal(rule.relaxed, false, `${rule.id} must never be marked relaxed`)
  }
})
