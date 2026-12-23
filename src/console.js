/* global orca */
// The console. Four everyday places — 概览 / 流程 / 队列 / 验收 — and 设置 behind the gear, in a
// 360px sidebar. Every word a person reads here is Chinese; the worker's own vocabulary (a Gate id,
// a Port name, a Stage name) is kept where it is a name, and translated where it was a sentence.
//
// Two rules this file holds to:
//   · Nothing on screen is a log line. `unrecovered · 1 running · 3 waiting` was the old footer;
//     now the footer is 「● 就绪」 until something is actually wrong, and then one sentence says
//     what. `activationCount` never reaches the screen, though `status.get` still answers it.
//   · The page paints only what the worker said. Every list here is one `plugin.request` away from
//     what it draws, and a request that fails says so instead of leaving an older answer standing.
//
// `orca` is the frame shell's global (types/orca-frame.d.ts), defined before this script runs. The
// Tab names below are the ones src/worker.ts validates: a frame cannot import the worker's module,
// so the list appears on both sides of the bridge.

const TABS = ['overview', 'pipeline', 'queue', 'acceptance', 'settings']
const FIRST_TAB = TABS[0]
/** Over this many Episode folders the Overview stops asking for each stage table on every open. */
const MAX_STATUS_READS = 24

// ── the shell ────────────────────────────────────────────────────────────────────────────────
const tabs = Array.from(document.querySelectorAll('[role="tab"][data-tab]'))
const panels = Array.from(document.querySelectorAll('[role="tabpanel"][data-tab]'))
const foot = document.getElementById('foot')
const footDot = document.getElementById('foot-dot')
const footText = document.getElementById('foot-text')
const footLink = document.getElementById('foot-link')

// ── 概览: the first-run guide, then the Episodes a scan found ─────────────────────────────────
const onboarding = document.getElementById('onboarding')
const onboardingInput = document.getElementById('onboarding-input')
const onboardingSave = document.getElementById('onboarding-save')
const onboardingScan = document.getElementById('onboarding-scan')
const onboardingNote = document.getElementById('onboarding-note')
const overviewLive = document.getElementById('overview-live')
const overviewNextTitle = document.getElementById('overview-next-title')
const overviewNextSub = document.getElementById('overview-next-sub')
const overviewNext = document.getElementById('overview-next')
const overviewCount = document.getElementById('overview-count')
const overviewList = document.getElementById('overview-list')
const overviewEmpty = document.getElementById('overview-empty')
const overviewEmptyDetail = document.getElementById('overview-empty-detail')
const overviewEmptySettings = document.getElementById('overview-empty-settings')

// ── 流程: one Episode's nine Stages down one line ─────────────────────────────────────────────
const pipelineEmpty = document.getElementById('pipeline-empty')
const pipelineLive = document.getElementById('pipeline-live')
const pipelineBarTitle = document.getElementById('pipeline-bar-title')
const pipelineBarBadge = document.getElementById('pipeline-bar-badge')
const pipelineSwitch = document.getElementById('pipeline-switch')
const pipelineTimeline = document.getElementById('pipeline-timeline')
const pipelineNote = document.getElementById('pipeline-note')
const pipelineGoOverview = document.getElementById('pipeline-go-overview')

// ── 队列: two slots and the Jobs waiting on them ──────────────────────────────────────────────
const queuePorts = document.getElementById('queue-ports')
const queueCount = document.getElementById('queue-count')
const queueEmpty = document.getElementById('queue-empty')
const queueJobs = document.getElementById('queue-jobs')
const queueNote = document.getElementById('queue-note')

// ── 验收: the conclusion, then signatures, frames, Gates and the technical detail ─────────────
const acceptanceEmpty = document.getElementById('acceptance-empty')
const acceptanceLive = document.getElementById('acceptance-live')
const acceptanceVerdict = document.getElementById('acceptance-verdict')
const acceptanceVerdictBadge = document.getElementById('acceptance-verdict-badge')
const acceptanceVerdictTitle = document.getElementById('acceptance-verdict-title')
const acceptanceVerdictSub = document.getElementById('acceptance-verdict-sub')
const acceptanceVerdictAction = document.getElementById('acceptance-verdict-action')
const acceptanceRelaxed = document.getElementById('acceptance-relaxed')
const acceptanceRelaxedText = document.getElementById('acceptance-relaxed-text')
const acceptanceRelaxedLink = document.getElementById('acceptance-relaxed-link')
const acceptanceReviewCount = document.getElementById('acceptance-review-count')
const acceptanceReview = document.getElementById('acceptance-review')
const acceptanceFramesCount = document.getElementById('acceptance-frames-count')
const acceptanceFrames = document.getElementById('acceptance-frames')
const acceptanceGatesCount = document.getElementById('acceptance-gates-count')
const acceptanceGates = document.getElementById('acceptance-gates')
const acceptanceTechBody = document.getElementById('acceptance-tech-body')
const acceptanceDesk = document.getElementById('acceptance-desk')
const acceptanceDeskHint = document.getElementById('acceptance-desk-hint')
const acceptanceNote = document.getElementById('acceptance-note')

// ── 设置: four groups, in the order a person configures them ──────────────────────────────────
const settingsRootInput = document.getElementById('settings-root-input')
const settingsRootSave = document.getElementById('settings-root-save')
const settingsRootScan = document.getElementById('settings-root-scan')
const settingsRootSource = document.getElementById('settings-root-source')
const settingsRootScanNote = document.getElementById('settings-root-scan-note')
const settingsRootNote = document.getElementById('settings-root-note')
const presetName = document.getElementById('preset-name')
const presetVersion = document.getElementById('preset-version')
const presetBadge = document.getElementById('preset-badge')
const presetCounts = document.getElementById('preset-counts')
const presetIssues = document.getElementById('preset-issues')
const mcpRunning = document.getElementById('mcp-running')
const mcpAddress = document.getElementById('mcp-address')
const mcpState = document.getElementById('mcp-state')
const mcpConflictBanner = document.getElementById('mcp-conflict-banner')
const mcpConflictTitle = document.getElementById('mcp-conflict-title')
const mcpConflictDetail = document.getElementById('mcp-conflict-detail')
const redlineBoundary = document.getElementById('redline-boundary')
const redlineSaveScope = document.getElementById('redline-save-scope')
const redlineHard = document.getElementById('redline-hard')
const redlineSoft = document.getElementById('redline-soft')
const redlinePreset = document.getElementById('redline-preset')
const redlineAudit = document.getElementById('redline-audit')
const redlineCache = document.getElementById('redline-cache')
const redlineNote = document.getElementById('redline-note')

// ── the words ────────────────────────────────────────────────────────────────────────────────
// A Stage's name is the descriptor's; what a person reads is its Chinese label. These two tables
// are the only place the two meet, and nothing here decides what a Stage does.
const STAGE_ORDER = ['script', 'voice', 'lip-sync', 'render', 'mix', 'qa', 'review', 'delivery', 'hygiene']
const STAGE_LABEL = {
  script: '脚本',
  voice: '配音',
  'lip-sync': '口型',
  render: '渲染',
  mix: '混音',
  qa: '质检',
  review: '审片',
  delivery: '交付',
  hygiene: '清理'
}
const STAGE_VERB = {
  script: '写脚本',
  voice: '配音',
  'lip-sync': '做口型',
  render: '渲染',
  mix: '混音',
  qa: '跑质检',
  review: '审片',
  delivery: '交付',
  hygiene: '清理'
}
/** What a Stage State means, said the way a person would say it. */
const STAGE_NOTE = {
  pending: '未开始',
  succeeded: '已完成',
  failed: '失败',
  stale: '待重跑',
  skipped: '已跳过',
  running: '进行中',
  blocked: '阻塞'
}
/**
 * The tone each Stage State's badge wears. Seven entries for seven states, because a Stage badge
 * that falls back to `neutral` is a finished Stage that reads as one nobody started.
 * `run` is this file's accent tone: `.badge-run` paints `--ovs-accent`, the host blue.
 */
const STAGE_TONE = {
  pending: 'neutral',
  running: 'run',
  succeeded: 'ok',
  blocked: 'warn',
  stale: 'warn',
  failed: 'danger',
  skipped: 'neutral'
}
/**
 * Which Chinese badge an Episode's overall footing gets, and in what tone. These are Episode-level
 * states decided by `stateOf`, not Stage states — a Place that indexes this table with a Stage
 * state is looking up a key that is not here.
 */
const EPISODE_STATE = {
  blocked: { label: '阻塞', tone: 'warn' },
  failed: { label: '失败', tone: 'danger' },
  running: { label: '进行中', tone: 'run' },
  stale: { label: '待重跑', tone: 'warn' },
  review: { label: '待验收', tone: 'warn' },
  pending: { label: '未开始', tone: 'neutral' },
  done: { label: '已完成', tone: 'ok' }
}
/** A queue Job's state, without the worker's own vocabulary leaking through. */
const JOB_STATE = {
  queued: { label: '排队', tone: 'neutral' },
  running: { label: '运行中', tone: 'run' },
  blocked: { label: '阻塞', tone: 'warn' },
  failed: { label: '失败', tone: 'danger' }
}
/** Which Port belongs to which label. The Port name is the kernel's, the label is the person's. */
const PORT_LABEL = { tts: 'TTS', 'avatar-gpu': 'GPU' }
/** The block reasons `src/stages.ts` allows, in words a person can act on. */
const BLOCK_REASON = {
  'human-review': '等你签收',
  'owner-credential': '等账号授权',
  quota: '等额度恢复',
  'external-approval': '等外部审批'
}
/** How the index decided one folder; the chip beside an Episode says which. */
const SOURCE_CHIP = {
  declared: { label: '已声明', tone: 'chip-ok' },
  alias: { label: '别名', tone: 'chip-info' },
  guessed: { label: '自动识别', tone: 'chip-auto' },
  corrected: { label: '人工确认', tone: 'chip-info' },
  unrecognized: { label: '无法识别', tone: 'chip-auto' }
}
const KIND_LABEL = { episode: '期数', template: '模板', shared: '共享' }
/** A machine Gate's verdict, and the count the section header carries. */
const GATE_LABEL = { pass: '通过', fail: '未通过' }

// ── small helpers ────────────────────────────────────────────────────────────────────────────
/** A Tab this build draws, whatever a stored name or a post says. */
function knownTab(name) {
  return TABS.includes(name) ? name : FIRST_TAB
}

/** One element of a known tag, with its class and its text: the three things a row ever needs. */
function node(tag, className, text) {
  const element = document.createElement(tag)
  if (className) element.className = className
  if (text !== undefined) element.textContent = String(text)
  return element
}

/** A badge, which is a span with a tone and a sentence. */
function badge(tone, text) {
  return node('span', `badge badge-${tone}`, text)
}

/** A chip, which is the same idea with a rounder shape. */
function chip(className, text) {
  return node('span', `chip ${className}`, text)
}

/** `root` + `slug`, POSIX style: the index keeps no `dir`, so the folder is named from its parts. */
function episodeDir(root, slug) {
  return `${String(root ?? '').replace(/\/+$/, '')}/${slug}`
}

/** The clock part of an ISO timestamp, or nothing when the worker sent something else. */
function clockOf(iso) {
  const match = /\d{2}:\d{2}/.exec(String(iso ?? ''))
  return match ? match[0] : ''
}

/** The footer, which is one dot and one sentence — never a counter. */
function setFooter(tone, text, jump) {
  foot.dataset.tone = tone
  footDot.className = `dot dot-${tone === 'fixed' ? 'idle' : tone === 'ok' ? 'ok' : tone === 'warn' ? 'warn' : 'danger'}`
  footText.textContent = text
  if (jump) {
    footLink.hidden = false
    footLink.textContent = jump.label
    footLink.dataset.jump = jump.tab
  } else {
    footLink.hidden = true
    footLink.textContent = ''
    delete footLink.dataset.jump
  }
}

/** The worker cannot answer: one sentence, in the one place the footer reads. */
function markUnavailable(error) {
  setFooter('down', `后台没响应 · ${error.code ?? 'error'}`)
}

// ── what the page last heard, so a redraw never guesses ──────────────────────────────────────
/** What the worker last said about the projects root. The page never invents one. */
let projectsRoot = { saved: null, effective: null, source: 'unset' }
/** The index the last scan (or `index.list`) answered; `null` is 「还没扫描」, not 「0 期」. */
let index = null
/** Episode folder → its nine Stage rows, or the reason they could not be read. */
const episodeStatus = new Map()
/** The Episode a person is following, as `console.episode.get` answered it. */
let currentEpisode = null
/** What the last `queue.get` and `mcp.status` said: the footer is computed from these two. */
let lastQueue = null
let lastMcp = null

// ── 概览 ────────────────────────────────────────────────────────────────────────────────────
/** Which of the Overview's three states is on screen, and why. */
function renderOverview() {
  const configured = projectsRoot.effective !== null
  const unset = projectsRoot.source === 'unset' || !configured
  onboarding.hidden = !unset
  if (unset) {
    // The inline field is the whole point of the first-run card: never send a person to 设置 to
    // type the path the card is already asking for.
    if (document.activeElement !== onboardingInput) onboardingInput.value = projectsRoot.saved ?? ''
    overviewLive.hidden = true
    overviewEmpty.hidden = true
    return
  }

  const entries = index === null ? [] : episodesOf(index)
  if (index === null || entries.length === 0) {
    overviewLive.hidden = true
    overviewEmpty.hidden = false
    overviewEmptyDetail.textContent =
      index === null
        ? '这个目录还没扫描。点「只读扫描」，找到的期数会出现在这里。'
        : `扫描完成，${projectsRoot.effective} 里还没有任何一期视频。`
    return
  }

  overviewEmpty.hidden = true
  overviewLive.hidden = false
  overviewCount.textContent = `${entries.length} 期`
  overviewList.replaceChildren(...entries.map(episodeRow))

  const next = recommendation(entries)
  overviewNextTitle.textContent = next.title
  overviewNextSub.textContent = next.sub
  overviewNext.textContent = next.label
  overviewNext.dataset.slug = next.slug
  overviewNext.dataset.tab = next.tab
}

/** The Episode folders in an index, in the order the scan listed them. */
function episodesOf(list) {
  return (Array.isArray(list.entries) ? list.entries : []).filter((entry) => entry.kind === 'episode')
}

/** One Episode's nine Stage rows, or `null` when they were not read (or not readable). */
function stagesOf(entry) {
  const read = episodeStatus.get(episodeDir(index?.root, entry.slug))
  return read && read.ok === true ? read.stages : null
}

/**
 * What one Episode's Stage table says about it, as a tone and a label. `blocked` outranks
 * `failed`, because a Stage waiting on a person is not a bug to fix; a run still going outranks
 * a Stage nobody started, because that is where the next minute of work is.
 */
function stateOf(stages) {
  if (!stages || stages.length === 0) return 'pending'
  const states = stages.map((row) => row.state?.state ?? 'pending')
  if (states.includes('blocked')) return 'blocked'
  if (states.includes('failed')) return 'failed'
  if (states.includes('running')) return 'running'
  const unfinished = states.filter((state) => state !== 'succeeded' && state !== 'skipped')
  if (unfinished.length === 0) return states.includes('succeeded') ? 'review' : 'done'
  // 待重跑 outranks 未开始: a Stage with a good run behind it is not new work, and the timeline
  // below already offers it as the next thing to do (`currentStageIndex` orders it the same way).
  if (states.includes('stale')) return 'stale'
  return 'pending'
}

/** What a person would do next on this Episode, in three words at most. */
function nextStepText(stages) {
  if (stages === null) return '还在读步骤'
  const at = currentStageIndex(stages)
  if (at === -1) return '九步都跑完了'
  const row = stages[at]
  const state = row.state?.state ?? 'pending'
  const label = STAGE_LABEL[row.name] ?? row.name
  if (state === 'running') return `正在进行：${label}`
  if (state === 'blocked') return `卡在：${label}`
  if (state === 'failed') return `要修：${label}`
  if (state === 'stale') return `要重跑：${label}`
  return `下一步：${label}`
}

/** One Episode row: its name, how far it got, and how the scan found it. */
function episodeRow(entry) {
  const stages = stagesOf(entry)
  const state = stateOf(stages)
  const meta = EPISODE_STATE[state]

  const row = node('li')
  const button = node('button', 'episode')
  button.type = 'button'
  button.dataset.slug = entry.slug
  button.dataset.action = 'open-episode'
  button.setAttribute('aria-current', String(currentEpisode !== null && currentEpisode.slug === entry.slug))

  const top = node('span', 'ep-top')
  top.appendChild(node('span', 'ep-title', entry.slug))
  top.appendChild(badge(meta.tone, meta.label))
  button.appendChild(top)

  const line = node('span', 'ep-meta')
  const source = SOURCE_CHIP[entry.confidence] ?? SOURCE_CHIP.unrecognized
  line.appendChild(chip(source.tone, source.label))
  const steps = stages === null ? 9 : stages.length
  const done = stages === null ? 0 : stages.filter((one) => one.state?.state === 'succeeded').length
  line.appendChild(node('span', 'ep-updated', stages === null ? '步骤还没读到' : `${steps} 步中已完成 ${done} 步`))
  button.appendChild(line)

  const prog = node('span', 'ep-prog')
  const minibar = node('span', 'minibar')
  minibar.setAttribute('aria-hidden', 'true')
  for (let at = 0; at < steps; at += 1) {
    const bar = node('i')
    const state2 = stages === null ? 'pending' : stages[at].state?.state ?? 'pending'
    if (state2 === 'succeeded' || state2 === 'skipped') bar.className = 'on'
    else if (state2 === 'running') bar.className = 'cur'
    else if (state2 === 'failed') bar.className = 'bad'
    minibar.appendChild(bar)
  }
  prog.appendChild(minibar)
  prog.appendChild(node('span', 'ep-prog-t', `${KIND_LABEL[entry.kind] ?? entry.kind} · ${nextStepText(stages)}`))
  button.appendChild(prog)

  button.addEventListener('click', () => void openEpisode(entry))
  row.appendChild(button)
  return row
}

/**
 * What to do next, in the order the ticket fixes: 阻塞 > 失败 > 进行中 > 第一个未开始 > 待验收.
 * Decided from the Stage tables already read, so the card is a reading, not a second guess.
 */
function recommendation(entries) {
  const ranked = []
  for (const entry of entries) {
    const stages = stagesOf(entry)
    const state = stateOf(stages)
    const order = { blocked: 0, failed: 1, running: 2, stale: 3, pending: 4, review: 5, done: 6 }[state] ?? 7
    ranked.push({ entry, stages, state, order })
  }
  ranked.sort((left, right) => left.order - right.order)
  const first = ranked[0]
  if (!first) return { title: '先扫描项目目录', sub: '还没有读到任何一期', label: '去设置', slug: '', tab: 'settings' }

  const label = first.entry.slug
  const stages = first.stages ?? []
  const stageAt = (state) => stages.find((row) => (row.state?.state ?? 'pending') === state)
  const position = (row) => (row ? STAGE_ORDER.indexOf(row.name) + 1 : 0)

  if (first.state === 'blocked') {
    const row = stageAt('blocked')
    const reason = BLOCK_REASON[row?.state?.reason] ?? '等一个人处理'
    return {
      title: `先处理「${label}」的阻塞`,
      sub: `第 ${position(row)} 步「${STAGE_LABEL[row?.name] ?? '流程'}」${reason}`,
      label: '去看这一期',
      slug: label,
      tab: 'queue'
    }
  }
  if (first.state === 'failed') {
    const row = stageAt('failed')
    const message = row?.state?.error?.message ?? '这一步没跑完'
    return {
      title: `修好「${label}」的${STAGE_LABEL[row?.name] ?? '某一步'}`,
      sub: `第 ${position(row)} 步失败：${message}`,
      label: '去看这一期',
      slug: label,
      tab: 'pipeline'
    }
  }
  if (first.state === 'running') {
    const row = stageAt('running')
    const at = clockOf(row?.state?.startedAt)
    return {
      title: `继续「${label}」的${STAGE_LABEL[row?.name] ?? '当前步骤'}`,
      sub: `第 ${position(row)} 步进行中${at === '' ? '' : ` · ${at} 开始`}`,
      label: '去看进度',
      slug: label,
      tab: 'pipeline'
    }
  }
  if (first.state === 'review') {
    return {
      title: `打开「${label}」的验收`,
      sub: '九步都跑完了，机器门禁和你需要签收的项目都在这儿',
      label: '去验收',
      slug: label,
      tab: 'acceptance'
    }
  }
  if (first.state === 'done') {
    return { title: `「${label}」已经交付`, sub: '没有需要你处理的步骤', label: '回看这一期', slug: label, tab: 'pipeline' }
  }
  const row = stageAt('pending') ?? stageAt('stale') ?? stages[0]
  return {
    title: `开始「${label}」的${STAGE_LABEL[row?.name] ?? '第一步'}`,
    sub: `第 ${position(row) || 1} 步还没开始`,
    label: `去${STAGE_VERB[row?.name] ?? '开工'}`,
    slug: label,
    tab: 'pipeline'
  }
}

/** A person picked an Episode: remember it, then follow it into 流程. */
async function openEpisode(entry) {
  const picked = { slug: entry.slug, dir: episodeDir(index?.root, entry.slug) }
  currentEpisode = picked
  selectTab('pipeline', { remember: true })
  renderPipeline()
  try {
    await orca.plugin.request('console.episode.set', picked)
  } catch (error) {
    setNote(pipelineNote, `没记住这次选择 · ${error.code ?? 'error'}`)
  }
}

// ── 流程 ────────────────────────────────────────────────────────────────────────────────────
/** One Stage's own sentence: what it did, what it is waiting for, or what broke. */
function stageNote(row) {
  const state = row.state ?? { state: 'pending' }
  const at = clockOf(state.startedAt)
  switch (state.state) {
    case 'running':
      return `进行中${at === '' ? '' : ` · ${at} 开始`}`
    case 'succeeded':
      return '已完成'
    case 'failed':
      return `失败 · ${state.error?.message ?? state.error?.kind ?? '没跑完'}`
    case 'blocked':
      return `阻塞 · ${BLOCK_REASON[state.reason] ?? '等一个人处理'}（解除条件：${state.unblockedBy}）`
    case 'stale':
      return `待重跑 · ${(state.upstreamChanged ?? []).map((one) => STAGE_LABEL[one] ?? one).join('、')} 变了`
    case 'skipped':
      return `已跳过 · ${state.skipReason}`
    default:
      return '未开始'
  }
}

/**
 * The one Stage holding the Episode up, in the order the ticket fixes: 阻塞 > 失败 > 进行中 >
 * 待重跑 > 第一个未开始. It is the only row that gets a solid button: nine buttons would make the
 * page a wall of choices, and eight of them would be the wrong next thing to do.
 */
function currentStageIndex(stages) {
  for (const wanted of ['blocked', 'failed', 'running', 'stale', 'pending']) {
    const at = stages.findIndex((row) => (row.state?.state ?? 'pending') === wanted)
    if (at !== -1) return at
  }
  return -1
}

/** What the current Stage offers, which is the action the Stage table allows and nothing more. */
function stageAction(row) {
  const state = row.state?.state ?? 'pending'
  if (state === 'running') return { label: '查看任务', tab: 'queue' }
  if (state === 'blocked' || state === 'failed') return { label: '去队列处理', tab: 'queue' }
  return { label: `去${STAGE_VERB[row.name] ?? '跑一步'}`, tab: 'queue' }
}

/** One Stage down the timeline: a dot, its two names, what it came to, and at most one button. */
function stageRow(row, index2, isCurrent) {
  const state = row.state?.state ?? 'pending'
  const item = node('li', 'tl')
  item.dataset.st = state
  item.dataset.stage = row.name

  const glyph = state === 'succeeded' ? '✓' : state === 'failed' ? '✕' : state === 'running' ? '▶' : ''
  const dot = node('span', 'tl-dot', glyph)
  dot.setAttribute('aria-hidden', 'true')
  item.appendChild(dot)

  const body = node('span', 'tl-body')
  const head = node('span', 'tl-head')
  head.appendChild(node('span', 'tl-name', `${index2 + 1}. ${STAGE_LABEL[row.name] ?? row.name}`))
  head.appendChild(badge(STAGE_TONE[state] ?? 'neutral', STAGE_NOTE[state] ?? state))
  body.appendChild(head)
  body.appendChild(node('span', 'tl-en', row.name))
  body.appendChild(node('span', 'tl-note', stageNote(row)))

  if (isCurrent) {
    const action = stageAction(row)
    const button = node('button', 'btn btn-primary btn-sm tl-cta', action.label)
    button.type = 'button'
    button.dataset.stage = row.name
    button.dataset.tab = action.tab
    button.addEventListener('click', () => selectTab(action.tab, { remember: true }))
    body.appendChild(button)
  }
  item.appendChild(body)
  return item
}

/** 流程: the Episode bar first, then its nine Stages, or the way back to 概览. */
function renderPipeline() {
  const entry = currentEpisode === null ? null : episodesOf(index ?? {}).find((one) => one.slug === currentEpisode.slug)
  const stages = entry ? stagesOf(entry) : null
  if (!entry) {
    pipelineEmpty.hidden = false
    pipelineLive.hidden = true
    return
  }
  pipelineEmpty.hidden = true
  pipelineLive.hidden = false
  pipelineBarTitle.textContent = entry.slug
  const state = stateOf(stages)
  pipelineBarBadge.replaceChildren(badge(EPISODE_STATE[state].tone, EPISODE_STATE[state].label))
  pipelineSwitch.textContent = `切换期数（${episodesOf(index ?? {}).length}）`

  if (stages === null) {
    const read = episodeStatus.get(currentEpisode.dir)
    pipelineTimeline.replaceChildren()
    setNote(pipelineNote, `这一步的读数还没拿到${read && read.ok === false ? ` · ${read.code ?? 'error'}` : ''}`)
    return
  }
  const current = currentStageIndex(stages)
  pipelineTimeline.replaceChildren(...stages.map((row, at) => stageRow(row, at, at === current)))
  setNote(pipelineNote, '九步都在这儿：绿色已完成，蓝色进行中，琥珀等你处理，红色失败。')
}

// ── 队列 ────────────────────────────────────────────────────────────────────────────────────
/** One slot: what runs on it, what waits behind it, and a bar that says how full it is. */
function portCard(port) {
  const card = node('div', 'card port')
  const key = node('span', 'port-k')
  const dot = node('span', `dot ${port.unrecovered ? 'dot-warn' : port.running ? 'dot-run' : 'dot-idle'}`)
  dot.setAttribute('aria-hidden', 'true')
  key.appendChild(dot)
  key.appendChild(node('span', '', PORT_LABEL[port.port] ?? port.port))
  card.appendChild(key)

  if (port.unrecovered) card.appendChild(node('span', 'port-v', `上次运行没跑完${port.waiting > 0 ? ` · 还有 ${port.waiting} 个在等` : ''}`))
  else if (port.running) card.appendChild(node('span', 'port-v', `运行中 1 · 排队 ${port.waiting}`))
  else card.appendChild(node('span', 'port-v', `空闲${port.waiting > 0 ? ` · 排队 ${port.waiting}` : ''}`))

  const meter = node('span', 'meter')
  meter.setAttribute('aria-hidden', 'true')
  const fill = node('i')
  const busy = port.running ? 100 : port.waiting > 0 ? Math.min(90, port.waiting * 18) : 0
  fill.setAttribute('style', `width:${busy}%`)
  if (!port.running) fill.className = 'idle'
  meter.appendChild(fill)
  card.appendChild(meter)
  return card
}

/** One Job's one-line detail: why it waits, what broke, or how far it got. */
function jobDetail(job) {
  if (job.state === 'queued') return job.ahead > 0 ? `前面还有 ${job.ahead} 个任务` : '下一个就轮到它'
  if (job.state === 'blocked') return `卡在：${job.blockedReason ?? '需要一个人处理'}`
  if (job.state === 'failed') return `失败 · ${job.error?.message ?? job.error?.kind ?? '没跑完'}`
  if (job.progress) return `已处理 ${job.progress.done} / ${job.progress.total}`
  return '正在跑'
}

/** One Job card: a colour bar down the left, its name, its state, and the buttons it allows. */
function jobCard(job) {
  const meta = JOB_STATE[job.state] ?? JOB_STATE.queued
  const card = node('li', 'card job')
  card.dataset.job = job.id
  card.dataset.state = job.state
  card.dataset.tone = meta.tone === 'neutral' ? 'idle' : meta.tone

  const main = node('span', 'job-main')
  const top = node('span', 'job-top')
  top.appendChild(node('span', 'job-name', `${STAGE_LABEL[job.stage] ?? job.stage} · ${job.episode}`))
  top.appendChild(badge(meta.tone, meta.label))
  main.appendChild(top)
  main.appendChild(node('span', 'job-note', jobDetail(job)))
  card.appendChild(main)

  const actions = node('span', 'job-actions')
  // A failed Job is a Job to run again, and `queue.run` is the request that does it. 重试 needs no
  // new protocol: it is the same call the Pipeline Tab makes, with `force` on.
  if (job.state === 'failed') {
    const retry = node('button', 'btn btn-accent btn-sm', '重试')
    retry.type = 'button'
    retry.dataset.action = 'retry'
    retry.addEventListener('click', () => void retryJob(job))
    actions.appendChild(retry)
  }
  // A blocked Job is waiting on a person, and the thing it waits for is in 验收.
  if (job.state === 'blocked') {
    const go = node('button', 'btn btn-accent btn-sm', '去处理')
    go.type = 'button'
    go.dataset.action = 'go-acceptance'
    go.addEventListener('click', () => selectTab('acceptance', { remember: true }))
    actions.appendChild(go)
  }
  // Everything else is exactly what the worker offered: 恢复 for a run nobody can claim, 取消 for
  // the rest. A button the queue would refuse is never drawn (Spec §4.10 guard 2).
  for (const action of Array.isArray(job.actions) ? job.actions : []) {
    const label = action === 'recover' ? '恢复' : '取消'
    const button = node('button', `btn btn-sm ${action === 'recover' ? 'btn-accent' : 'btn-ghost'}`, label)
    button.type = 'button'
    button.dataset.action = action
    button.setAttribute('aria-label', `${label}「${STAGE_LABEL[job.stage] ?? job.stage} · ${job.episode}」`)
    button.addEventListener('click', () => void actOnJob(job.id, action))
    actions.appendChild(button)
  }
  if (actions.children.length > 0) card.appendChild(actions)
  return card
}

/** Draws one `queue.get` answer, or says there is nothing queued. */
function renderQueue(answer) {
  lastQueue = answer && answer.ok === true ? answer : null
  const jobs = Array.isArray(answer?.jobs) ? answer.jobs : []
  const ports = Array.isArray(answer?.ports) ? answer.ports : []
  queuePorts.replaceChildren(...ports.map(portCard))
  queueEmpty.hidden = jobs.length > 0
  queueJobs.replaceChildren(...jobs.map(jobCard))
  queueCount.textContent = jobs.length > 0 ? `${jobs.length} 个` : '0 个'
  if (!jobs.length && answer?.reading?.tone === 'alert') setNote(queueNote, '')
}

/** Sends one action to the worker, then redraws from the answer: no ghost rows, no guessing. */
async function actOnJob(jobId, action) {
  queueNote.textContent = '正在处理…'
  try {
    await orca.plugin.request(action === 'recover' ? 'queue.recover' : 'queue.cancel', { jobId })
  } catch (error) {
    queueNote.textContent = `${action === 'recover' ? '恢复' : '取消'}失败 · ${error.code ?? 'error'}`
    return
  }
  queueNote.textContent = ''
  await refreshQueue()
}

/** Runs the Job's Stage again. The same request the Pipeline Tab makes, with `force` on. */
async function retryJob(job) {
  queueNote.textContent = '正在重新排队…'
  try {
    await orca.plugin.request('queue.run', { dir: job.dir, stage: job.stage, force: true })
  } catch (error) {
    queueNote.textContent = `重试失败 · ${error.code ?? 'error'}`
    return
  }
  queueNote.textContent = ''
  await refreshQueue()
}

/** Reads the queue as it is now. A failed read says so instead of showing older rows. */
async function refreshQueue() {
  try {
    renderQueue(await orca.plugin.request('queue.get'))
  } catch (error) {
    queueNote.textContent = `队列读数没拿到 · ${error.code ?? 'error'}`
  }
}

// ── 验收 ────────────────────────────────────────────────────────────────────────────────────
/** One reading in its own unit. `src/acceptance.ts` decides the number; this prints it. */
function unitText(value, unit) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
  switch (unit) {
    case 'ratio':
      return `${(value * 100).toFixed(1)}%`
    case 'percent':
      return `${value.toFixed(1)}%`
    case 'ms':
      return `${value.toFixed(1)} ms`
    case 's':
      return `${value.toFixed(2)} s`
    case 'LUFS':
      return `${value.toFixed(1)} LUFS`
    case 'dBTP':
      return `${value.toFixed(1)} dBTP`
    case 'chars':
      return `${Math.round(value)} 字`
    default:
      return Number.isInteger(value) ? String(value) : value.toFixed(2)
  }
}

/** How a check compares: at least, at most, or exactly. */
function compareText(check) {
  if (check.compare === 'min') return '≥'
  if (check.compare === 'max') return '≤'
  return '='
}

/** The room left, signed: a shortfall reads as a minus, never as a bare number. */
function marginText(check) {
  const delta = check.delta ?? 0
  return `${delta < 0 ? '−' : '+'}${unitText(Math.abs(delta), check.unit)}`
}

/** One check: what it compares, the reading, the threshold and the room left. */
function checkRow(check) {
  const row = node('span', 'check')
  row.dataset.metric = check.metric
  row.dataset.passed = String(check.passed)
  row.appendChild(node('span', 'check-k', check.label))
  const value = node('span', 'check-v')
  value.dataset.passed = String(check.passed)
  if (check.actual === null || check.actual === undefined) {
    value.appendChild(node('b', '', '未测量'))
    value.appendChild(node('span', 'margin', `需要 ${compareText(check)} ${unitText(check.threshold, check.unit)}`))
  } else {
    value.appendChild(node('b', '', unitText(check.actual, check.unit)))
    value.appendChild(node('span', '', ` ${compareText(check)} ${unitText(check.threshold, check.unit)} `))
    value.appendChild(node('span', 'margin', marginText(check)))
  }
  row.appendChild(value)
  return row
}

/** One Gate, folded shut by default: six of them open would bury the frames above. */
function gateCard(gate) {
  const item = node('li')
  const details = node('details', 'gate')
  if (gate.passed !== true) details.setAttribute('open', '')

  const summary = node('summary')
  summary.appendChild(node('span', 'gate-id', gate.id))
  summary.appendChild(node('span', 'gate-title', gate.title))
  const tone = gate.passed === true ? 'ok' : 'danger'
  const label = gate.passed === true ? GATE_LABEL.pass : GATE_LABEL.fail
  const holder = node('span', 'gate-badge')
  holder.appendChild(badge(tone, label))
  summary.appendChild(holder)
  const chev = node('span', 'chev', '›')
  chev.setAttribute('aria-hidden', 'true')
  summary.appendChild(chev)
  details.appendChild(summary)

  const checks = node('div', 'checks')
  const list = Array.isArray(gate.checks) ? gate.checks : []
  if (list.length === 0) checks.appendChild(node('span', 'check-k', '这一道门禁没有逐条读数'))
  for (const check of list) checks.appendChild(checkRow(check))
  if (Array.isArray(gate.evidence) && gate.evidence.length > 0) {
    checks.appendChild(node('span', 'gate-evidence', `证据：${gate.evidence.join(' · ')}`))
  }
  details.appendChild(checks)
  item.appendChild(details)
  return item
}

/** One signature only a person can give. */
function reviewRow(item) {
  const row = node('li', 'card review-item')
  row.dataset.item = item.id
  row.dataset.signed = String(item.signed === true)

  const top = node('span', 'ri-top')
  top.appendChild(node('span', 'ri-id', item.id))
  top.appendChild(badge(item.signed === true ? 'ok' : 'warn', item.signed === true ? '已签收' : '待签收'))
  const button = node('button', `btn btn-xs ${item.signed === true ? 'btn-ghost' : 'btn-accent'}`, item.signed === true ? '撤回' : '签收')
  button.type = 'button'
  button.dataset.action = item.signed === true ? 'unsign' : 'sign'
  button.setAttribute('aria-pressed', String(item.signed === true))
  button.setAttribute('aria-label', `${item.signed === true ? '撤回' : '签收'} ${item.id}：${item.label}`)
  button.addEventListener('click', () => void signItem(item.id, item.signed !== true))
  top.appendChild(button)
  row.appendChild(top)

  row.appendChild(node('span', 'ri-label', item.label))
  row.appendChild(node('span', 'ri-sub', item.signed === true ? '已记入这次的验收记录' : '签收表示你已亲自看过'))
  return row
}

/**
 * One frame. A real `dataUrl` is drawn as an `<img>`; a file this build could not turn into an
 * image keeps its grey plate and the reason, so four placeholders never look like four pictures.
 */
function frameFigure(frame) {
  const figure = node('figure', 'frame')
  figure.dataset.frame = frame.name
  const image = node('img', 'frame-image')
  image.setAttribute('alt', frame.name)
  image.setAttribute('loading', 'lazy')
  image.src = frame.dataUrl
  figure.appendChild(image)
  figure.appendChild(node('figcaption', 'frame-name', frame.name))
  return figure
}

/** A file the worker could not draw: named, with the reason, and never an empty box. */
function unreadableFigure(entry) {
  const figure = node('figure', 'frame')
  figure.dataset.frame = entry.name
  figure.appendChild(node('p', 'frame-fallback', `${entry.name} · ${entry.reason}；打开 Review Desk 可以直接看`))
  figure.appendChild(node('figcaption', 'frame-name', entry.name))
  return figure
}

/** The three lines under 技术详情: where the numbers came from, and the paths behind them. */
function techRow(key, value) {
  const row = node('div', 'tech-row')
  row.appendChild(node('span', '', key))
  row.appendChild(node('span', '', value))
  return row
}

/** The footer sentence that has to be true whether or not an Episode has reached 验收 yet. */
function relaxedText(answer) {
  const count = typeof answer?.relaxedCount === 'number' ? answer.relaxedCount : 0
  const ids = Array.isArray(answer?.relaxed) ? answer.relaxed : []
  if (count === 0) return '预设的每条规则都在生效，没有放宽。'
  return `预设里有 ${count} 条规则已放宽（${ids.join('、')}），它们不再拦截。`
}

/** Draws one `acceptance.get` answer, or the empty state and why there is nothing to draw. */
function renderAcceptance(answer) {
  if (!answer || answer.ok !== true) {
    acceptanceEmpty.hidden = false
    acceptanceLive.hidden = true
    setNote(acceptanceNote, answer && answer.error ? `这门验收暂时打不开 · ${answer.error.code ?? answer.error.message}` : '')
    return
  }

  const report = answer.report ?? {}
  const gates = Array.isArray(report.gates) ? report.gates : []
  const review = Array.isArray(report.review) ? report.review : []
  const passed = gates.filter((gate) => gate.passed === true).length
  const unsigned = review.filter((item) => item.signed !== true).length

  acceptanceEmpty.hidden = true
  acceptanceLive.hidden = false
  acceptanceVerdict.dataset.verdict = String(report.verdict ?? 'incomplete')
  acceptanceVerdictTitle.textContent = verdictTitle(report, gates, passed, unsigned)
  acceptanceVerdictSub.textContent = verdictSub(report, gates, passed)
  acceptanceVerdictBadge.replaceChildren(badge(verdictTone(report), verdictBadge(report, unsigned)))
  acceptanceVerdictAction.textContent = verdictAction(report, review)
  acceptanceVerdictAction.hidden = report.verdict === 'passed'

  acceptanceReviewCount.textContent = unsigned === 0 ? '全部已签' : `${unsigned} 项待签`
  acceptanceReview.replaceChildren(...review.map(reviewRow))
  const frames = Array.isArray(answer.frames) ? answer.frames : []
  const unreadable = Array.isArray(answer.unreadableFrames) ? answer.unreadableFrames : []
  acceptanceFramesCount.textContent = `${frames.length + unreadable.length} 张`
  acceptanceFrames.replaceChildren(...frames.map(frameFigure), ...unreadable.map(unreadableFigure))
  acceptanceGatesCount.textContent = `${passed}/${gates.length} 通过`
  acceptanceGates.replaceChildren(...gates.map(gateCard))

  acceptanceTechBody.replaceChildren(
    techRow('期数目录', answer.episode?.dir ?? '—'),
    techRow('预设', `${answer.preset?.id ?? '—'} ${answer.preset?.version ?? ''}`.trim()),
    techRow('读数来源', answer.readings ? `${answer.readings.path}（${answer.readings.measuredAt}）` : '还没有读数文档'),
    techRow('门禁定义', answer.gatesFile ?? '—'),
    techRow('上次结论', answer.recorded ? `${answer.recorded.at} · ${answer.recorded.verdict}` : '还没有记录过')
  )

  const url = answer.reviewDesk?.url ?? ''
  acceptanceDesk.dataset.url = url
  acceptanceDeskHint.textContent = url === '' ? '还没有地址：先跑一次验收。' : `在浏览器打开 ${url}`
  setNote(acceptanceNote, '')
}

/** The one headline the Tab leads with. */
function verdictTitle(report, gates, passed, unsigned) {
  if (report.verdict === 'passed') return '全部签收完成，可以发布'
  if (report.verdict === 'failed') {
    const blocking = Array.isArray(report.blocking) && report.blocking.length > 0 ? report.blocking.join('、') : '一道门禁'
    return `${blocking} 没通过，先修好再谈签收`
  }
  if (report.verdict === 'awaiting-review') return `差最后 ${unsigned} 项人工签收`
  return '还没有测出结论'
}

/** The one line under it: which half is done and which is not. */
function verdictSub(report, gates, passed) {
  if (report.verdict === 'passed') return `机器门禁 ${passed}/${gates.length} 通过，人工签收也齐了`
  if (report.verdict === 'failed') return `机器门禁 ${passed}/${gates.length} 通过 · 失败的门禁不会因为签收而变绿`
  if (report.verdict === 'awaiting-review') return `机器门禁 ${passed}/${gates.length} 已通过，签收完成后即可发布`
  return gates.length === 0 ? '这一期的预设没有声明门禁，也就无从判定' : '读数还没进来'
}

function verdictTone(report) {
  if (report.verdict === 'passed') return 'ok'
  if (report.verdict === 'failed') return 'danger'
  return 'warn'
}

function verdictBadge(report, unsigned) {
  if (report.verdict === 'passed') return '可以发布'
  if (report.verdict === 'failed') return '未通过'
  if (report.verdict === 'awaiting-review') return unsigned === 0 ? '可以发布' : '待人工签收'
  return '还没测'
}

function verdictAction(report, review) {
  if (report.verdict === 'failed') return '重跑门禁'
  return review.some((item) => item.signed !== true) ? '开始签收' : '重跑门禁'
}

/** The one sentence a person reads under 结论, so 「已放宽」 is never only on another Tab. */
function renderRelaxed(answer) {
  acceptanceRelaxedText.textContent = relaxedText(answer)
  const relaxed = typeof answer?.relaxedCount === 'number' ? answer.relaxedCount : 0
  acceptanceRelaxed.className = relaxed === 0 ? 'relaxed quiet' : 'relaxed'
  acceptanceRelaxedLink.hidden = relaxed === 0
}

/** Signs one item and redraws from the worker: a signature nothing re-read would be a ghost. */
async function signItem(item, signed) {
  acceptanceNote.textContent = '正在记录…'
  try {
    await orca.plugin.request('acceptance.sign', { item, signed })
  } catch (error) {
    acceptanceNote.textContent = `没能记下这一项 · ${error.code ?? 'error'}`
    return
  }
  await refreshAcceptance()
}

/** Judges again and records what it found, then redraws from the recorded answer. */
async function rerunGates() {
  acceptanceNote.textContent = '正在重跑门禁…'
  try {
    await orca.plugin.request('acceptance.judge', currentEpisode ? { dir: currentEpisode.dir } : {})
  } catch (error) {
    acceptanceNote.textContent = `重跑失败 · ${error.code ?? 'error'}`
    return
  }
  await refreshAcceptance()
}

/** The one press that asks the Tab's own question, whichever it is. */
function actOnVerdict() {
  if (acceptanceVerdict.dataset.verdict === 'failed') void rerunGates()
  else if (acceptanceVerdict.dataset.verdict === 'awaiting-review') focusFirstUnsigned()
  else void rerunGates()
}

/** Puts the keyboard on the first item still waiting, because that is what 「开始签收」 promises. */
function focusFirstUnsigned() {
  for (const row of acceptanceReview.children) {
    if (row.dataset && row.dataset.signed === 'false') {
      for (const child of row.children) {
        for (const inner of child.children) {
          if (inner.dataset && inner.dataset.action === 'sign') {
            inner.focus?.()
            return
          }
        }
      }
    }
  }
  acceptanceNote.textContent = '这一期的签收项都已经签完了。'
}

/**
 * Opens the Review Desk in the default browser. The frame only allows this on a press, and a
 * window nobody can see cannot ask for consent, so a refusal leaves the address on screen.
 */
async function openReviewDesk() {
  const url = acceptanceDesk.dataset.url ?? ''
  if (url === '') {
    acceptanceNote.textContent = '还没有 Review Desk 地址：先跑一次验收。'
    return
  }
  if (!orca.shell || typeof orca.shell.openExternal !== 'function') {
    acceptanceNote.textContent = `这个面板打不开浏览器（只有桌面版可以）。请手动打开 ${url}`
    return
  }
  try {
    const answer = await orca.shell.openExternal(url)
    acceptanceNote.textContent =
      answer && answer.opened === true ? '' : `请手动打开 ${url}（${answer?.reason ?? '没有打开'}）`
  } catch (error) {
    acceptanceNote.textContent = `没能打开 ${url} · ${error.code ?? 'error'}；请手动打开。`
  }
}

/** Reads the Acceptance as it is now. A failed read keeps the empty state and says what broke. */
async function refreshAcceptance() {
  try {
    const answer = await orca.plugin.request('acceptance.get', currentEpisode ? { dir: currentEpisode.dir } : undefined)
    renderAcceptance(answer)
  } catch (error) {
    acceptanceEmpty.hidden = false
    acceptanceLive.hidden = true
    acceptanceNote.textContent = `验收读数没拿到 · ${error.code ?? 'error'}`
  }
}

// ── 设置 ────────────────────────────────────────────────────────────────────────────────────
/** Which answer is in force, in the three cases a person has to be able to tell apart. */
function projectsRootReading(answer) {
  if (answer?.source === 'settings' && answer.effective) return `来自设置 · ${answer.effective}`
  if (answer?.source === 'environment' && answer.effective) return `来自环境变量 · ${answer.effective}`
  return '还没有配置 · 保存一个项目文件夹，或设置 ORCA_VIDEO_STUDIO_ROOT'
}

/** Draws the saved path into both fields, and says where the answer came from. */
function renderProjectsRoot(answer) {
  projectsRoot = {
    saved: answer?.saved ?? null,
    effective: answer?.effective ?? null,
    source: answer?.source ?? 'unset'
  }
  // Never clobber what a person is typing: a field keeps its text until they press 保存.
  if (document.activeElement !== settingsRootInput) settingsRootInput.value = projectsRoot.saved ?? ''
  if (document.activeElement !== onboardingInput) onboardingInput.value = projectsRoot.saved ?? ''
  settingsRootSource.textContent = projectsRootReading(projectsRoot)
  settingsRootScan.disabled = projectsRoot.effective === null
  renderOverview()
}

/** The four confidence tiers one scan counted. */
function confidenceText(counts) {
  const declared = counts?.declared ?? 0
  const alias = counts?.alias ?? 0
  const guessed = counts?.guessed ?? 0
  const unrecognized = counts?.unrecognized ?? 0
  return `已声明 ${declared} · 别名 ${alias} · 自动识别 ${guessed} · 无法识别 ${unrecognized}`
}

/**
 * Draws the Episodes the index holds. `null` is 「这个后台还没扫描过」, which is not the same fact
 * as 「扫了，里面没有」, so the two say different things.
 */
function renderEpisodes(list) {
  index = list ?? null
  renderOverview()
  renderPipeline()
  void refreshStatuses()
}

/** Reads each Episode's nine Stage rows, so the Overview can rank them and 流程 can draw them. */
async function refreshStatuses() {
  const entries = index === null ? [] : episodesOf(index)
  const root = index?.root
  episodeStatus.clear()
  for (const entry of entries.slice(0, MAX_STATUS_READS)) {
    const dir = episodeDir(root, entry.slug)
    try {
      const answer = await orca.plugin.request('stage.status', { dir })
      episodeStatus.set(dir, answer && answer.ok === true ? { ok: true, stages: answer.stages } : { ok: false, code: answer?.error?.code })
    } catch (error) {
      episodeStatus.set(dir, { ok: false, code: error.code ?? 'error' })
    }
  }
  renderOverview()
  renderPipeline()
}

/** One Preset card: what this build ships, as its own files answered. */
function renderPreset(answer) {
  if (answer === null || answer === undefined) {
    presetName.textContent = '—'
    presetVersion.textContent = ''
    presetBadge.replaceChildren(badge('neutral', '没有找到预设'))
    presetCounts.textContent = '这个构建没有带任何预设，所以没有门禁和模板可列。'
    presetIssues.replaceChildren()
    return
  }
  presetName.textContent = answer.id
  presetVersion.textContent = answer.version ?? ''
  presetBadge.replaceChildren(badge(answer.validated === true ? 'ok' : 'warn', answer.validated === true ? '校验通过' : '校验有问题'))
  presetCounts.textContent = `${answer.name ?? answer.id} · ${answer.gates ?? 0} 个机器门禁 · ${answer.rules ?? 0} 条预设红线 · ${answer.templates ?? 0} 个模板`
  presetIssues.replaceChildren(
    ...(Array.isArray(answer.issues) ? answer.issues : []).map((issue) => {
      const row = node('li', '', issue)
      return row
    })
  )
}

/** What the MCP listener is doing, in the two shapes a person has to act on differently. */
function renderMcpStatus(status) {
  lastMcp = status ?? null
  const port = status?.port ?? status?.error?.port ?? ''
  const host = status?.host ?? '127.0.0.1'
  mcpAddress.textContent = port === '' ? `${host}` : `${host}:${port}`
  const conflict = status && status.state === 'conflict' && status.error
  mcpRunning.hidden = Boolean(conflict)
  mcpConflictBanner.hidden = !conflict
  if (conflict) {
    mcpConflictTitle.textContent = `端口被占用（${conflict.port}）`
    // The PID and the command are facts a person acts on. The worker's own `hint` is an English
    // sentence, and this Tab already says the same thing in Chinese, so it is not printed twice.
    mcpConflictDetail.textContent = [
      conflict.pid ? `占用进程 PID：${conflict.pid}` : '',
      conflict.command ? `命令：${conflict.command}` : ''
    ]
      .filter((line) => line !== '')
      .join(' · ')
  }
  if (!conflict) {
    mcpState.textContent = ''
    const dot = node('span', 'dot', '')
    dot.className = 'dot dot-ok'
    dot.setAttribute('aria-hidden', 'true')
    mcpState.appendChild(dot)
    mcpState.appendChild(node('span', '', status?.state === 'listening' ? '运行中' : '已停止'))
    mcpState.dataset.state = status?.state === 'listening' ? 'listening' : 'stopped'
  }
  renderFooter()
}

/** One red line: its id and title, the sentence it answers with, and its switch when it has one. */
function ruleRow(rule) {
  const row = node('li', 'card rule')
  row.dataset.rule = rule.id
  row.dataset.layer = rule.layer
  row.dataset.relaxed = String(rule.relaxed === true)

  const top = node('span', 'rule-top')
  if (rule.id && rule.id !== rule.title) top.appendChild(node('span', 'rule-id', rule.id))
  top.appendChild(node('span', 'rule-name', rule.title))
  // A hard rule says it cannot be closed; a relaxed Preset rule says exactly that instead.
  if (rule.relaxed === true) top.appendChild(badge('warn', '已放宽'))
  else if (rule.closable === true) top.appendChild(badge('run', '可开关'))
  else if (rule.layer === 'hard') top.appendChild(badge('danger', '🔒 不可关闭'))
  else top.appendChild(badge('warn', '⚠ 仅警告'))
  if (rule.closable === true) {
    const toggle = node('button', 'switch')
    toggle.type = 'button'
    toggle.dataset.rule = rule.id
    toggle.setAttribute('role', 'switch')
    toggle.setAttribute('aria-checked', String(rule.enabled === true))
    toggle.setAttribute('aria-label', rule.title)
    toggle.addEventListener('click', () => void setRuleEnabled(rule.id, rule.enabled !== true))
    top.appendChild(toggle)
  }
  row.appendChild(top)

  if (rule.match) row.appendChild(node('span', 'rule-match', rule.match))
  if (rule.message) row.appendChild(node('span', 'rule-message', rule.message))
  if (rule.relaxed === true) row.appendChild(node('span', 'rule-relaxed', '已放宽 · 不再拦截'))
  return row
}

/** A Preset that declares no red lines is a fact worth printing, not an empty box. */
function presetEmptyRow() {
  return node('li', 'card rule rule-empty', '这个预设没有声明自己的红线，所以这里没有可以放宽的规则。')
}

/** One observed tool call: when, who, what, and what a `before` hook made of it. */
function auditRow(entry) {
  const row = node('li', 'audit-entry')
  row.dataset.verdict = entry.verdict
  row.dataset.rule = entry.rule ?? ''
  const verdict = entry.verdict === 'pass' ? '已观察' : entry.verdict === 'deny' ? '已拒绝' : '已警告'
  row.textContent = `${clockOf(entry.at)} · ${entry.agent} · ${entry.summary} · ${verdict}${entry.rule ? ` ${entry.rule}` : ''}`
  return row
}

/** Draws what `agent.tool.after` recorded, newest first. An empty list says so. */
function renderAudit(entries) {
  const list = Array.isArray(entries) ? entries : []
  if (list.length === 0) {
    redlineAudit.replaceChildren(node('li', 'audit-entry audit-empty', '这次后台启动以来还没有观察到工具调用。'))
    return
  }
  redlineAudit.replaceChildren(...list.map(auditRow))
}

/** What the judgements read (Spec §4.7.2 rule 2): the workspace root and the upstream branches. */
function renderRedLineCache(cache) {
  const root = cache?.workspaceRoot ?? '没有工作区'
  const branch = cache?.currentBranch ?? '没有分支'
  const upstream = Array.isArray(cache?.upstreamBranches) ? cache.upstreamBranches : []
  redlineCache.textContent =
    upstream.length === 0 ? `${root} · ${branch} · 没有分支有上游` : `${root} · ${branch} · 有上游：${upstream.join('、')}`
}

/** Draws the 安全红线 group from one `hooks.redlines` answer. */
function renderRedLines(answer) {
  const hard = Array.isArray(answer?.hard) ? answer.hard : []
  const soft = Array.isArray(answer?.soft) ? answer.soft : []
  const preset = Array.isArray(answer?.preset) ? answer.preset : []
  redlineBoundary.textContent = answer?.boundary ?? ''
  redlineSaveScope.textContent = answer?.saveScope ?? ''
  redlineHard.replaceChildren(...hard.map(ruleRow))
  redlineSoft.replaceChildren(...soft.map(ruleRow))
  redlinePreset.replaceChildren(...(preset.length === 0 ? [presetEmptyRow()] : preset.map(ruleRow)))
  renderRelaxed(answer)
}

/** Turns one Preset rule off or on, then redraws from the worker: a switch nothing re-read lies. */
async function setRuleEnabled(id, enabled) {
  redlineNote.textContent = '正在记录…'
  try {
    renderRedLines(await orca.plugin.request('hooks.preset.set', { id, enabled }))
    redlineNote.textContent = enabled ? `${id} 又开始拦截了` : `${id} 已放宽，不再拦截`
  } catch (error) {
    redlineNote.textContent = `没能改 ${id} · ${error.code ?? 'error'}`
    return
  }
  await refreshAudit()
}

async function refreshAudit() {
  try {
    const answer = await orca.plugin.request('hooks.audit')
    renderAudit(answer?.entries)
  } catch (error) {
    redlineNote.textContent = `观察记录没拿到 · ${error.code ?? 'error'}`
  }
}

/** Reads the red lines, the audit and the cache: the three readings 设置 draws. */
async function refreshRedLines() {
  try {
    renderRedLines(await orca.plugin.request('hooks.redlines'))
  } catch (error) {
    redlineNote.textContent = `红线读数没拿到 · ${error.code ?? 'error'}`
    return
  }
  await refreshAudit()
  try {
    renderRedLineCache(await orca.plugin.request('hooks.cache.get'))
  } catch (error) {
    redlineNote.textContent = `红线缓存没拿到 · ${error.code ?? 'error'}`
  }
}

// ── the projects root, from either field ────────────────────────────────────────────────────
async function refreshProjectsRoot() {
  try {
    renderProjectsRoot(await orca.plugin.request('settings.projectsRoot.get'))
  } catch (error) {
    settingsRootSource.textContent = `项目目录读数没拿到 · ${error.code ?? 'error'}`
  }
}

/** Saves whichever field the person typed in, then says which answer is now in force. */
async function saveProjectsRoot(from) {
  const field = from === 'onboarding' ? onboardingInput : settingsRootInput
  const note = from === 'onboarding' ? onboardingNote : settingsRootNote
  const path = String(field.value ?? '').trim()
  setNote(note, '正在保存…')
  try {
    renderProjectsRoot(await orca.plugin.request('settings.projectsRoot.set', { path }))
    setNote(note, projectsRoot.effective === null ? '已保存 · 现在没有配置任何目录' : `已保存 · ${projectsRoot.effective}`)
  } catch (error) {
    setNote(note, `没能保存 · ${error.code ?? 'error'}`)
  }
}

/**
 * The one press that reads a folder (Spec §4.8.2 / ADR-0011): no write into the folder, and the
 * Overview redraws from the answer instead of asking the worker a second time.
 */
async function scanProjectsRoot(from) {
  const note = from === 'onboarding' ? onboardingNote : settingsRootNote
  if (projectsRoot.effective === null) {
    setNote(note, '还没配置目录 · 先填一个路径再扫描')
    return
  }
  setNote(note, '正在扫描…')
  let answer
  try {
    answer = await orca.plugin.request('index.scan', { root: projectsRoot.effective })
  } catch (error) {
    setNote(note, `扫描失败 · ${error.code ?? 'error'}`)
    return
  }
  if (!answer || answer.ok !== true) {
    setNote(note, `扫描被拒绝 · ${answer?.error?.code ?? 'error'}`)
    return
  }
  renderEpisodes(answer.index)
  settingsRootScanNote.textContent = `扫描了 ${answer.index.root} · ${confidenceText(answer.index.counts)}`
  const found = episodesOf(answer.index).length
  setNote(note, found === 0 ? '只读扫描完成 · 这个目录里没有找到期数' : `只读扫描完成 · 找到 ${found} 期`)
}

/** Sets a status line, keeping the two styles: a hint in the metadata colour, nothing when empty. */
function setNote(element, text) {
  element.textContent = text
}

/** Reads the remembered index, which is what a reopened panel draws before anyone presses 扫描. */
async function refreshEpisodes() {
  try {
    const answer = await orca.plugin.request('index.list')
    if (answer && answer.ok === true) renderEpisodes(answer.index)
    else setNote(pipelineNote, `索引没拿到 · ${answer?.error?.code ?? 'error'}`)
  } catch (error) {
    setNote(pipelineNote, `索引没拿到 · ${error.code ?? 'error'}`)
  }
}

async function refreshPreset() {
  try {
    renderPreset(await orca.plugin.request('preset.get'))
  } catch (error) {
    renderPreset(null)
    presetIssues.replaceChildren(node('li', '', `预设读数没拿到 · ${error.code ?? 'error'}`))
  }
}

async function refreshMcpStatus() {
  try {
    renderMcpStatus(await orca.plugin.request('mcp.status'))
  } catch {
    // Keep the current reading when the worker cannot answer: a wrong 运行中 is worse than none.
  }
}

/** Reads which Episode a person was following, so a reopened panel lands on the same one. */
async function refreshCurrentEpisode() {
  try {
    currentEpisode = await orca.plugin.request('console.episode.get')
  } catch {
    currentEpisode = null
  }
  renderPipeline()
}

// ── the footer's one sentence ──────────────────────────────────────────────────────────────
/**
 * 就绪, or one plain sentence about the one thing that is wrong, with a button that goes where a
 * person can see it. The developer counters stay out of here: `status.get` still answers
 * `activationCount`, and no Tab prints it.
 */
function renderFooter() {
  const jobs = Array.isArray(lastQueue?.jobs) ? lastQueue.jobs : []
  const ports = Array.isArray(lastQueue?.ports) ? lastQueue.ports : []
  const unrecovered = ports.filter((port) => port.unrecovered === true).length
  const failed = jobs.filter((job) => job.state === 'failed').length
  const blocked = jobs.filter((job) => job.state === 'blocked').length
  const conflict = lastMcp !== null && lastMcp.state === 'conflict'
  const port = lastMcp?.error?.port ?? lastMcp?.port ?? ''

  if (unrecovered > 0) {
    setFooter('warn', `需恢复 ${unrecovered} 个任务 · 上次运行没跑完`, { label: '去队列', tab: 'queue' })
    return
  }
  if (conflict) {
    setFooter('danger', `MCP ${port} 端口冲突 · Agent 连不上`, { label: '去设置', tab: 'settings' })
    return
  }
  if (blocked > 0) {
    setFooter('warn', `${blocked} 个任务在等人处理`, { label: '去队列', tab: 'queue' })
    return
  }
  if (failed > 0) {
    setFooter('warn', `${failed} 个任务没跑完`, { label: '去队列', tab: 'queue' })
    return
  }
  setFooter('ok', '就绪')
}

// ── Tabs ────────────────────────────────────────────────────────────────────────────────────
/**
 * Draws one Tab and hides the other four. `remember` asks the worker to keep the pick; `focus`
 * puts keyboard focus there, which is what pressing the status bar item asks the console to do.
 * A Tab that is entered is also a Tab that re-reads: there is no Refresh button any more, so
 * coming back to a Tab is the gesture that makes its reading current.
 */
function selectTab(name, options = {}) {
  const tab = knownTab(name)
  for (const button of tabs) {
    const selected = button.dataset.tab === tab
    button.setAttribute('aria-selected', String(selected))
    button.tabIndex = selected ? 0 : -1
  }
  for (const panel of panels) panel.hidden = panel.dataset.tab !== tab
  if (options.remember) {
    orca.plugin.request('console.tab.set', { tab }).catch((error) => {
      setFooter('warn', `分区没记住 · ${error.code ?? 'error'}`)
    })
  }
  if (options.focus) {
    window.focus()
    tabs.find((button) => button.dataset.tab === tab)?.focus()
  }
  if (options.refresh !== false) void readTab(tab)
  return tab
}

/** Asks for exactly what one Tab draws. Nothing else is refreshed behind the person's back. */
async function readTab(tab) {
  if (tab === 'overview') {
    await refreshProjectsRoot()
    await refreshEpisodes()
    return
  }
  if (tab === 'pipeline') {
    if (!index) await refreshEpisodes()
    renderPipeline()
    return
  }
  if (tab === 'queue') {
    await refreshQueue()
    renderFooter()
    return
  }
  if (tab === 'acceptance') {
    await refreshAcceptance()
    await refreshRedLines()
    return
  }
  if (tab === 'settings') {
    await refreshProjectsRoot()
    await refreshPreset()
    await refreshMcpStatus()
    await refreshRedLines()
  }
}

/** Arrow keys walk a tablist that has one tab stop, selecting as they go (WAI-ARIA tabs). */
function onTabKeydown(event) {
  const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key] ?? 0
  if (step === 0) return
  event.preventDefault()
  const from = TABS.indexOf(event.currentTarget.dataset.tab)
  selectTab(TABS[(from + step + TABS.length) % TABS.length], { remember: true, focus: true })
}

// ── wiring ──────────────────────────────────────────────────────────────────────────────────
for (const button of tabs) {
  button.addEventListener('click', () => selectTab(button.dataset.tab, { remember: true }))
  button.addEventListener('keydown', onTabKeydown)
}

footLink.addEventListener('click', () => {
  const tab = footLink.dataset.jump
  if (tab) selectTab(tab, { remember: true })
})

overviewNext.addEventListener('click', () => {
  const slug = overviewNext.dataset.slug
  const entry = episodesOf(index ?? {}).find((one) => one.slug === slug)
  if (entry) void openEpisode(entry)
  else selectTab(overviewNext.dataset.tab ?? 'overview', { remember: true })
})
overviewEmptySettings.addEventListener('click', () => selectTab('settings', { remember: true }))
pipelineGoOverview.addEventListener('click', () => selectTab('overview', { remember: true }))
pipelineSwitch.addEventListener('click', () => selectTab('overview', { remember: true }))

onboardingSave.addEventListener('click', () => void saveProjectsRoot('onboarding'))
onboardingScan.addEventListener('click', () => void scanProjectsRoot('onboarding'))
settingsRootSave.addEventListener('click', () => void saveProjectsRoot('settings'))
settingsRootScan.addEventListener('click', () => void scanProjectsRoot('settings'))

acceptanceVerdictAction.addEventListener('click', () => actOnVerdict())
acceptanceDesk.addEventListener('click', () => void openReviewDesk())
acceptanceRelaxedLink.addEventListener('click', () => selectTab('settings', { remember: true }))

// The status bar item's command stores Queue and posts it, so an open console follows the press.
orca.plugin.on('console.tab', (payload) => {
  if (!payload || typeof payload.tab !== 'string') return
  selectTab(payload.tab, { focus: payload.focus !== false })
})

// The worker posts the queue whenever a Job starts, settles or is let go; the Tab redraws from it.
orca.plugin.on('queue.changed', (payload) => {
  if (!payload || typeof payload !== 'object') return
  renderQueue(payload)
  renderFooter()
})

// The worker posts MCP status when a port conflict or a listener error happens (Spec §4.6.3).
orca.plugin.on('mcp.status', (payload) => {
  renderMcpStatus(payload)
})

// Draw the first Tab before the worker answers, then read everything on screen in one pass.
selectTab(FIRST_TAB, { refresh: false })
setFooter('fixed', '正在连接后台…')
void (async () => {
  try {
    // `status.get` answers `activationCount`, and nothing prints it: it is the cheapest proof that
    // this worker start is alive, and a footer that counted starts was the old design's worst habit.
    await orca.plugin.request('status.get')
    await refreshProjectsRoot()
    await refreshEpisodes()
    await refreshCurrentEpisode()
    await refreshQueue()
    await refreshMcpStatus()
    await refreshPreset()
    await refreshRedLines()
    const remembered = await orca.plugin.request('console.tab.get')
    // The landing Tab is read like any other: a panel that opens on yesterday's answer is worse
    // than one extra request.
    selectTab(remembered.tab)
    renderFooter()
  } catch (error) {
    markUnavailable(error)
  }
})()
