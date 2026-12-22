/* global orca */
// The console at M0 wrote five Tabs of empty state; M1 fills them. The worker still owns the
// remembered Tab and the status bar item, and this page now also draws the machine-level queue and
// one Episode's Acceptance (Spec §4.10): the Gates with their readings, the items a person signs,
// the frames as inline images, and the one click that opens the Review Desk in a browser.
// `orca` is the frame shell's global (types/orca-frame.d.ts), defined before this script runs.
// The five names below are the same ones src/worker.ts validates: a frame cannot import the worker's
// module, so the list appears on both sides of the bridge.
const TABS = ['episodes', 'pipeline', 'queue', 'acceptance', 'settings']
const FIRST_TAB = TABS[0]

const dot = document.getElementById('worker-dot')
const worker = document.getElementById('worker')
const note = document.getElementById('note')
const refresh = document.getElementById('refresh')
const tabs = Array.from(document.querySelectorAll('[role="tab"][data-tab]'))
const panels = Array.from(document.querySelectorAll('[role="tabpanel"][data-tab]'))

// The Queue Tab's parts (Spec §4.10): the Port slots, the reading, and one row per Job.
const queueEmpty = document.getElementById('queue-empty')
const queueLive = document.getElementById('queue-live')
const queueReading = document.getElementById('queue-reading')
const queueJobs = document.getElementById('queue-jobs')
const queueNote = document.getElementById('queue-note')
const portSlots = {
  tts: document.getElementById('queue-port-tts'),
  'avatar-gpu': document.getElementById('queue-port-avatar-gpu')
}

// The Acceptance Tab's parts (Spec §4.10): the verdict, the Gate rows, the human items, the frames
// and the two actions. The empty state stays until an Episode has an Acceptance to draw.
const acceptanceEmpty = document.getElementById('acceptance-empty')
const acceptanceLive = document.getElementById('acceptance-live')
const acceptanceVerdict = document.getElementById('acceptance-verdict')
const acceptanceEpisode = document.getElementById('acceptance-episode')
const acceptanceReading = document.getElementById('acceptance-reading')
const acceptanceGates = document.getElementById('acceptance-gates')
const acceptanceReview = document.getElementById('acceptance-review')
const acceptanceFrames = document.getElementById('acceptance-frames')
const acceptanceNote = document.getElementById('acceptance-note')
const acceptanceRerun = document.getElementById('acceptance-rerun')
const acceptanceDesk = document.getElementById('acceptance-desk')
// Spec §4.7.1: the one reading the Acceptance Tab always shows, whether or not an Episode has
// reached Acceptance yet — how many of the Preset's red lines a person has relaxed.
const acceptanceRelaxed = document.getElementById('acceptance-relaxed')

// The Settings Tab's projects root (Spec §4.8.2): the folder a person points the plugin at, the
// two actions that read and keep it, and the three lines that say which answer is in force.
const projectsRootInput = document.getElementById('projects-root-input')
const projectsRootSave = document.getElementById('projects-root-save')
const projectsRootScan = document.getElementById('projects-root-scan')
const projectsRootSource = document.getElementById('projects-root-source')
const projectsRootScanNote = document.getElementById('projects-root-scan-note')
const projectsRootNote = document.getElementById('projects-root-note')

// The Episodes Tab's read-only list (Spec §4.8.2): the empty state stays until a scan answers.
const episodesEmpty = document.getElementById('episodes-empty')
const episodesLive = document.getElementById('episodes-live')
const episodesRoot = document.getElementById('episodes-root')
const episodesList = document.getElementById('episodes-list')
const episodesNote = document.getElementById('episodes-note')

// The Settings Tab's red-line area (Spec §4.7.1, T6): the two fixed layers, the Preset's rules and
// their switches, the audit of observed tool calls, and the boundary sentence.
const redlineBoundary = document.getElementById('redline-boundary')
const redlineSaveScope = document.getElementById('redline-save-scope')
const redlineHard = document.getElementById('redline-hard')
const redlineSoft = document.getElementById('redline-soft')
const redlinePreset = document.getElementById('redline-preset')
const redlineAudit = document.getElementById('redline-audit')
const redlineCache = document.getElementById('redline-cache')
const redlineNote = document.getElementById('redline-note')

// The Settings Tab's MCP port-conflict banner (Spec §4.6.3).
const mcpConflictBanner = document.getElementById('mcp-conflict-banner')
const mcpConflictTitle = document.getElementById('mcp-conflict-title')
const mcpConflictDetail = document.getElementById('mcp-conflict-detail')
const mcpConflictHint = document.getElementById('mcp-conflict-hint')

function setWorker(state, text) {
  dot.dataset.state = state
  worker.textContent = text
}

function setNote(text) {
  note.textContent = text
}

/** The worker cannot answer: say so once, in the one place the footer reads. */
function markUnavailable(error) {
  setWorker('down', `Worker unavailable · ${error.code ?? 'error'}`)
}

/** A Tab this build draws, whatever a stored name or a post says. */
function knownTab(name) {
  return TABS.includes(name) ? name : FIRST_TAB
}

/** What one Port says: what runs on it, what waits, or that its run cannot be claimed. */
function portReading(port) {
  const waiting = port.waiting > 0 ? ` · ${port.waiting} waiting` : ''
  if (port.unrecovered) return `unrecovered · 1 running${waiting} · recover or cancel`
  if (!port.running) return `free · 0 running${waiting}`
  return `1 running · ${port.running.stage} · ${port.running.episode}${waiting}`
}

/** The one line under a Job's name: why it waits, what broke, or how far it got. */
function jobDetail(job) {
  if (job.state === 'queued') return `${job.ahead ?? 0} ahead`
  if (job.state === 'blocked') return `blocked: ${job.blockedReason ?? 'a person is needed'}`
  if (job.state === 'failed') return `failed: ${job.error?.kind ?? 'error'}`
  if (job.progress) return `${job.progress.done} of ${job.progress.total}`
  return ''
}

/**
 * One Job: its state, the Episode it belongs to, and exactly the actions the worker allows. A run
 * nobody can claim arrives with `recover` and `cancel` and no way to ask for another (`Spec §4.10`
 * guard 2), so this page never invents a button the queue would refuse.
 */
function jobRow(job) {
  const row = document.createElement('li')
  row.className = 'job'
  row.dataset.job = job.id
  row.dataset.state = job.state

  const head = document.createElement('div')
  head.className = 'job-head'
  const name = document.createElement('span')
  name.className = 'job-name'
  name.textContent = `${job.stage} · ${job.episode}`
  const state = document.createElement('span')
  state.className = 'job-state'
  state.textContent = job.state
  head.appendChild(name)
  head.appendChild(state)
  row.appendChild(head)

  const detail = jobDetail(job)
  if (detail !== '') {
    const line = document.createElement('span')
    line.className = 'job-detail'
    line.textContent = detail
    row.appendChild(line)
  }

  const actions = document.createElement('div')
  actions.className = 'job-actions'
  for (const action of Array.isArray(job.actions) ? job.actions : []) {
    const label = action === 'recover' ? 'Recover' : 'Cancel'
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'job-action'
    button.dataset.action = action
    button.textContent = label
    button.setAttribute('aria-label', `${label} ${job.stage} · ${job.episode}`)
    button.addEventListener('click', () => void actOnJob(job.id, action))
    actions.appendChild(button)
  }
  if (actions.children.length > 0) row.appendChild(actions)
  return row
}

/** Draws one `queue.get` answer: the Ports, the reading, and a row per Job. */
function renderQueue(answer) {
  const jobs = Array.isArray(answer?.jobs) ? answer.jobs : []
  const ports = Array.isArray(answer?.ports) ? answer.ports : []
  const empty = jobs.length === 0
  queueEmpty.hidden = !empty
  queueLive.hidden = empty
  for (const port of ports) {
    const slot = portSlots[port.port]
    if (slot) slot.textContent = portReading(port)
  }
  if (typeof answer?.reading?.text === 'string') queueReading.textContent = answer.reading.text
  queueJobs.replaceChildren(...jobs.map(jobRow))
}

/** Sends one action to the worker, then redraws from the answer: no ghost rows, no guessing. */
async function actOnJob(jobId, action) {
  queueNote.textContent = 'Working…'
  try {
    await orca.plugin.request(action === 'recover' ? 'queue.recover' : 'queue.cancel', { jobId })
  } catch (error) {
    queueNote.textContent = `Could not ${action} · ${error.code ?? 'error'}`
    return
  }
  await refreshQueue()
}

/** Reads the queue as it is now. A Tab that fails to read says so instead of showing old rows. */
async function refreshQueue() {
  try {
    renderQueue(await orca.plugin.request('queue.get'))
    queueNote.textContent = ''
  } catch (error) {
    queueNote.textContent = `Queue unavailable · ${error.code ?? 'error'}`
  }
}

/** Shows or hides the Settings Tab's MCP port-conflict banner from an `mcp.status` payload. */
function renderMcpStatus(status) {
  if (status && status.state === 'conflict' && status.error) {
    const { port, pid, command, hint } = status.error
    mcpConflictBanner.hidden = false
    mcpConflictTitle.textContent = `MCP port conflict (${port})`
    mcpConflictDetail.textContent = `Port: ${port} · PID: ${pid ?? 'unknown'} · Command: ${command ?? 'unknown'}`
    mcpConflictHint.textContent = hint ?? ''
    return
  }
  mcpConflictBanner.hidden = true
}

async function refreshMcpStatus() {
  try {
    renderMcpStatus(await orca.plugin.request('mcp.status'))
  } catch {
    // Keep the current banner state when the worker cannot answer.
  }
}

/**
 * One reading in its own unit. The unit belongs to the Preset's Gate file, so this table only prints
 * a number the worker already compared: it decides no threshold.
 */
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
      return `${Math.round(value)} chars`
    default:
      return Number.isInteger(value) ? String(value) : value.toFixed(2)
  }
}

/** How a Gate compares: at least, at most, or exactly. */
function compareText(check) {
  if (check.compare === 'min') return '≥'
  if (check.compare === 'max') return '≤'
  return '='
}

/** The room left, signed: a shortfall reads as a minus, never as a bare number. */
function marginText(check) {
  const delta = check.delta ?? 0
  return `${delta < 0 ? '-' : '+'}${unitText(Math.abs(delta), check.unit)}`
}

/**
 * One check: what it compares, the reading, the threshold and the room left (Spec §4.10's 逐条读数).
 * A Gate nobody measured says exactly that instead of printing a zero it never had.
 */
function checkRow(check) {
  const row = document.createElement('span')
  row.className = 'gate-check'
  row.dataset.metric = check.metric
  row.dataset.passed = String(check.passed)
  const bound = `${compareText(check)} ${unitText(check.threshold, check.unit)}`
  row.textContent =
    check.actual === null
      ? `${check.label} · not measured (needs ${bound})`
      : `${check.label} · ${unitText(check.actual, check.unit)} ${bound} (${marginText(check)})`
  return row
}

/** One Gate: its id and title, pass or fail, every check, and where the reading came from. */
function gateRow(gate) {
  const row = document.createElement('li')
  row.className = 'gate'
  row.dataset.gate = gate.id
  row.dataset.passed = String(gate.passed)
  row.dataset.severity = gate.severity

  const head = document.createElement('div')
  head.className = 'gate-head'
  const name = document.createElement('span')
  name.className = 'gate-name'
  name.textContent = `${gate.id} · ${gate.title}`
  const state = document.createElement('span')
  state.className = 'gate-state'
  state.textContent = gate.passed ? 'pass' : 'fail'
  head.appendChild(name)
  head.appendChild(state)
  row.appendChild(head)

  for (const check of Array.isArray(gate.checks) ? gate.checks : []) row.appendChild(checkRow(check))
  if (Array.isArray(gate.evidence) && gate.evidence.length > 0) {
    const evidence = document.createElement('span')
    evidence.className = 'gate-evidence'
    evidence.textContent = gate.evidence.join(' · ')
    row.appendChild(evidence)
  }
  return row
}

/** The one line the Tab leads with, and the only place a verdict is turned into words. */
function verdictText(report) {
  const review = Array.isArray(report.review) ? report.review : []
  const gates = Array.isArray(report.gates) ? report.gates : []
  const unsigned = review.filter((item) => !item.signed).length
  if (report.verdict === 'passed') return `Passed · ${gates.length} Gates and ${review.length} review items signed`
  if (report.verdict === 'awaiting-review') {
    return `Awaiting review · the machine Gates pass, ${unsigned} of ${review.length} items unsigned`
  }
  if (report.verdict === 'failed') {
    const blocking = Array.isArray(report.blocking) && report.blocking.length > 0 ? report.blocking.join(', ') : 'a Gate'
    return `Failed · ${blocking} ${blocking.includes(',') ? 'block' : 'blocks'}`
  }
  return 'Not measured yet · no reading covers these Gates'
}

/** One human review item: its words and the one action that changes it (Spec §4.10's 标记已复核). */
function reviewRow(item) {
  const row = document.createElement('li')
  row.className = 'review-item'
  row.dataset.item = item.id
  row.dataset.signed = String(item.signed)

  const label = document.createElement('span')
  label.className = 'review-label'
  label.textContent = `${item.id} · ${item.label}`

  const button = document.createElement('button')
  button.type = 'button'
  button.className = 'review-action'
  button.dataset.action = item.signed ? 'unsign' : 'sign'
  button.textContent = item.signed ? 'Signed' : 'Sign'
  button.setAttribute('aria-pressed', String(item.signed))
  button.setAttribute('aria-label', `${item.signed ? 'Unsign' : 'Sign'} ${item.id}: ${item.label}`)
  button.addEventListener('click', () => void signItem(item.id, item.signed !== true))

  row.appendChild(label)
  row.appendChild(button)
  return row
}

/**
 * One frame, as D2 measured it: an `<img>` with a `data:` URL draws in an HTML panel, while a
 * components panel's `Image` refuses one. D2 also measured that the failure is silent, so this
 * checks the decoded pixels itself and falls back to the file's name and the Review Desk.
 */
function frameFigure(frame) {
  const figure = document.createElement('figure')
  figure.className = 'frame'
  figure.dataset.frame = frame.name

  const image = document.createElement('img')
  image.className = 'frame-image'
  image.alt = frame.name
  image.loading = 'lazy'

  const fallback = document.createElement('p')
  fallback.className = 'frame-fallback'
  fallback.hidden = true
  fallback.textContent = `${frame.name} · this panel could not draw it; open the Review Desk to see the frame`

  const broke = () => {
    image.hidden = true
    fallback.hidden = false
  }
  image.addEventListener('load', () => {
    if (image.complete === true && image.naturalWidth > 0) return
    broke()
  })
  image.addEventListener('error', broke)
  image.src = frame.dataUrl

  const name = document.createElement('figcaption')
  name.className = 'frame-name'
  name.textContent = frame.name

  figure.appendChild(image)
  figure.appendChild(fallback)
  figure.appendChild(name)
  return figure
}

/** A file the worker could not turn into an image: named, with the reason, and never an empty box. */
function unreadableFigure(entry) {
  const figure = document.createElement('figure')
  figure.className = 'frame'
  figure.dataset.frame = entry.name
  const fallback = document.createElement('p')
  fallback.className = 'frame-fallback'
  fallback.textContent = `${entry.name} · ${entry.reason}; open the Review Desk to see the frame`
  figure.appendChild(fallback)
  return figure
}

/** Draws one `acceptance.get` answer, or the empty state and why there is nothing to draw. */
function renderAcceptance(answer) {
  if (!answer || answer.ok !== true) {
    acceptanceEmpty.hidden = false
    acceptanceLive.hidden = true
    acceptanceNote.textContent = answer && answer.error ? answer.error.message : ''
    return
  }

  const report = answer.report ?? {}
  acceptanceEmpty.hidden = true
  acceptanceLive.hidden = false
  acceptanceVerdict.dataset.verdict = String(report.verdict ?? 'incomplete')
  acceptanceVerdict.textContent = verdictText(report)
  acceptanceEpisode.textContent = `${answer.episode.slug} · ${answer.preset.id} ${answer.preset.version}`
  acceptanceReading.textContent =
    answer.readings === null || answer.readings === undefined
      ? 'Nothing measured yet · no reading document for this Episode'
      : `${answer.readings.source} · ${answer.readings.measuredAt} · ${answer.readings.path}`
  acceptanceGates.replaceChildren(...(Array.isArray(report.gates) ? report.gates : []).map(gateRow))
  acceptanceReview.replaceChildren(...(Array.isArray(report.review) ? report.review : []).map(reviewRow))
  acceptanceFrames.replaceChildren(
    ...(Array.isArray(answer.frames) ? answer.frames : []).map(frameFigure),
    ...(Array.isArray(answer.unreadableFrames) ? answer.unreadableFrames : []).map(unreadableFigure)
  )
  // The address is the worker's, so this page never carries a port or a host of its own.
  acceptanceDesk.dataset.url = answer.reviewDesk?.url ?? ''
  acceptanceNote.textContent = ''
}

/** Signs one review item and redraws from the worker: a signature nothing re-read would be a ghost. */
async function signItem(item, signed) {
  acceptanceNote.textContent = 'Working…'
  try {
    await orca.plugin.request('acceptance.sign', { item, signed })
  } catch (error) {
    acceptanceNote.textContent = `Could not sign ${item} · ${error.code ?? 'error'}`
    return
  }
  await refreshAcceptance()
}

/** Judges again and records what it found, then redraws from the recorded answer. */
async function rerunGates() {
  acceptanceNote.textContent = 'Judging…'
  try {
    await orca.plugin.request('acceptance.judge')
  } catch (error) {
    acceptanceNote.textContent = `Could not rerun the Gates · ${error.code ?? 'error'}`
    return
  }
  await refreshAcceptance()
}

/**
 * Opens the Review Desk in the default browser (Spec §4.10's 双轨). The frame only allows this on a
 * press, and a window nobody can see cannot ask for consent, so a refusal leaves the address on
 * screen for a person to open by hand.
 */
async function openReviewDesk() {
  const url = acceptanceDesk.dataset.url ?? ''
  if (url === '') {
    acceptanceNote.textContent = 'No Review Desk address yet: judge an Episode first.'
    return
  }
  if (!orca.shell || typeof orca.shell.openExternal !== 'function') {
    acceptanceNote.textContent = `This panel cannot open a browser (desktop only). Open ${url} yourself.`
    return
  }
  try {
    const answer = await orca.shell.openExternal(url)
    acceptanceNote.textContent =
      answer && answer.opened === true ? '' : `Open it yourself: ${url} (${answer?.reason ?? 'not opened'})`
  } catch (error) {
    acceptanceNote.textContent = `Could not open ${url} · ${error.code ?? 'error'}; open it yourself.`
  }
}

/** Reads the Acceptance as it is now. A failed read keeps the empty state and says what broke. */
async function refreshAcceptance() {
  try {
    renderAcceptance(await orca.plugin.request('acceptance.get'))
  } catch (error) {
    acceptanceEmpty.hidden = false
    acceptanceLive.hidden = true
    acceptanceNote.textContent = `Acceptance unavailable · ${error.code ?? 'error'}`
  }
}

/**
 * The line the Acceptance Tab always carries (Spec §4.7.1): how many of the Preset's red lines are
 * no longer enforced. Zero is said plainly rather than left blank, because a person reading the Tab
 * has to be able to tell "nothing was relaxed" from "this Tab did not ask".
 */
function relaxedText(answer) {
  const count = typeof answer?.relaxedCount === 'number' ? answer.relaxedCount : 0
  const ids = Array.isArray(answer?.relaxed) ? answer.relaxed : []
  if (count === 0) return '有 0 条 Preset 规则已放宽 · every Preset red line is still enforced'
  return `有 ${count} 条 Preset 规则已放宽 · ${ids.join(', ')}`
}

/** One red line: its id and name, the sentence it answers with, and its switch when it has one. */
function ruleRow(rule) {
  const row = document.createElement('li')
  row.className = 'rule'
  row.dataset.rule = rule.id
  row.dataset.layer = rule.layer
  row.dataset.relaxed = String(rule.relaxed === true)

  const head = document.createElement('div')
  head.className = 'rule-head'
  const name = document.createElement('span')
  name.className = 'rule-name'
  name.textContent = `${rule.id} · ${rule.title}`
  const badge = document.createElement('span')
  badge.className = 'rule-badge'
  // A hard rule says it cannot be closed; a relaxed Preset rule says exactly that instead.
  badge.textContent = rule.relaxed === true ? '已放宽' : rule.closable === true ? 'preset' : 'locked'
  head.appendChild(name)
  head.appendChild(badge)
  row.appendChild(head)

  const match = document.createElement('span')
  match.className = 'rule-match'
  match.textContent = rule.match
  row.appendChild(match)

  const message = document.createElement('span')
  message.className = 'rule-message'
  message.textContent = rule.message
  row.appendChild(message)

  if (rule.closable === true) {
    const toggle = document.createElement('button')
    toggle.type = 'button'
    toggle.className = 'rule-toggle'
    toggle.dataset.rule = rule.id
    toggle.setAttribute('aria-pressed', String(rule.enabled === true))
    toggle.textContent = rule.enabled === true ? 'Relax' : 'Enforce again'
    toggle.setAttribute('aria-label', `${rule.enabled === true ? 'Relax' : 'Enforce again'} ${rule.id}: ${rule.title}`)
    toggle.addEventListener('click', () => void setRuleEnabled(rule.id, rule.enabled !== true))
    row.appendChild(toggle)
  }

  return row
}

/** What the worker last said about the projects root. The page never invents one. */
let projectsRootState = { saved: null, effective: null, source: 'unset' }

/** Which answer is in force, in the three cases a person has to be able to tell apart. */
function projectsRootReading(answer) {
  if (answer?.source === 'settings' && answer.effective) return `Configured · ${answer.effective}`
  if (answer?.source === 'environment' && answer.effective) return `Environment · ${answer.effective}`
  return 'Nothing configured · save a projects folder, or set ORCA_VIDEO_STUDIO_ROOT'
}

/** Draws the saved path, the line that says where it came from, and whether Scan can run. */
function renderProjectsRoot(answer) {
  projectsRootState = {
    saved: answer?.saved ?? null,
    effective: answer?.effective ?? null,
    source: answer?.source ?? 'unset'
  }
  // Never clobber what a person is typing: the field keeps focus until they press Save.
  if (document.activeElement !== projectsRootInput) {
    projectsRootInput.value = projectsRootState.saved ?? ''
  }
  projectsRootSource.textContent = projectsRootReading(projectsRootState)
  projectsRootScan.disabled = projectsRootState.effective === null
}

/** The four confidence tiers one scan counted, in the order the index ranks them. */
function confidenceText(counts) {
  const declared = counts?.declared ?? 0
  const alias = counts?.alias ?? 0
  const guessed = counts?.guessed ?? 0
  const unrecognized = counts?.unrecognized ?? 0
  return `${declared} declared · ${alias} alias · ${guessed} guessed · ${unrecognized} unrecognized`
}

/** One folder the index classified: its slug, what it is, and how sure the reading is. */
function episodeRow(entry) {
  const row = document.createElement('li')
  row.className = 'episode'
  row.dataset.slug = entry.slug
  row.dataset.kind = entry.kind
  row.dataset.confidence = entry.confidence
  row.textContent = `${entry.slug} · ${entry.kind} · ${entry.confidence}`
  return row
}

/**
 * Draws the Episodes Tab from one index. `null` is "this start has not scanned yet", which is not
 * the same fact as "the folder holds no Episode", so the M0 empty state stays in that case.
 */
function renderEpisodes(index) {
  if (index === null || index === undefined) {
    episodesLive.hidden = true
    episodesEmpty.hidden = false
    episodesNote.textContent = 'No scan yet: save a projects folder in Settings, then press Scan (read-only).'
    return
  }
  const entries = Array.isArray(index.entries) ? index.entries : []
  episodesLive.hidden = false
  episodesEmpty.hidden = true
  const counts = index.counts ?? {}
  episodesRoot.textContent = `${index.root} · ${counts.episode ?? 0} Episode · ${counts.template ?? 0} template · ${counts.shared ?? 0} shared`
  episodesList.replaceChildren(...entries.map(episodeRow))
  episodesNote.textContent = entries.length === 0
    ? 'The scan read this folder and found no Episode folder in it.'
    : 'Read-only scan: nothing was written into the folder.'
}

async function refreshProjectsRoot() {
  try {
    renderProjectsRoot(await orca.plugin.request('settings.projectsRoot.get'))
  } catch (error) {
    projectsRootSource.textContent = `Projects root unavailable · ${error.code ?? 'error'}`
  }
}

async function saveProjectsRoot() {
  const path = String(projectsRootInput.value ?? '').trim()
  projectsRootNote.textContent = 'Saving…'
  try {
    renderProjectsRoot(await orca.plugin.request('settings.projectsRoot.set', { path }))
    projectsRootNote.textContent =
      projectsRootState.effective === null
        ? 'Saved · nothing is configured now'
        : `Saved · ${projectsRootState.effective}`
  } catch (error) {
    projectsRootNote.textContent = `Could not save · ${error.code ?? 'error'}`
  }
}

/**
 * The one press that reads a folder (Spec §4.8.2 / ADR-0011): no Save, no write into the folder,
 * and the Episodes Tab redraws from the answer instead of asking the worker a second time.
 */
async function scanProjectsRoot() {
  if (projectsRootState.effective === null) {
    projectsRootNote.textContent = 'Cannot scan · index-root-missing · save a projects folder first'
    return
  }
  projectsRootNote.textContent = 'Scanning…'
  let answer
  try {
    answer = await orca.plugin.request('index.scan', { root: projectsRootState.effective })
  } catch (error) {
    projectsRootNote.textContent = `Scan failed · ${error.code ?? 'error'}`
    return
  }
  if (!answer || answer.ok !== true) {
    projectsRootNote.textContent = `Scan refused · ${answer?.error?.code ?? 'error'}`
    return
  }
  renderEpisodes(answer.index)
  projectsRootScanNote.textContent = `Scanned ${answer.index.root} · ${confidenceText(answer.index.counts)}`
  projectsRootNote.textContent = 'Read-only scan done · the folder was not written to'
}

async function refreshEpisodes() {
  try {
    const answer = await orca.plugin.request('index.list')
    if (answer && answer.ok === true) renderEpisodes(answer.index)
    else episodesNote.textContent = `Index unavailable · ${answer?.error?.code ?? 'error'}`
  } catch (error) {
    episodesNote.textContent = `Index unavailable · ${error.code ?? 'error'}`
  }
}

/** Draws the Settings Tab's red-line area from one `hooks.redlines` answer. */
function renderRedLines(answer) {
  const hard = Array.isArray(answer?.hard) ? answer.hard : []
  const soft = Array.isArray(answer?.soft) ? answer.soft : []
  const preset = Array.isArray(answer?.preset) ? answer.preset : []
  redlineBoundary.textContent = answer?.boundary ?? ''
  redlineSaveScope.textContent = answer?.saveScope ?? ''
  redlineHard.replaceChildren(...hard.map(ruleRow))
  redlineSoft.replaceChildren(...soft.map(ruleRow))
  redlinePreset.replaceChildren(
    ...(preset.length === 0
      ? [presetEmptyRow()]
      : preset.map(ruleRow))
  )
  acceptanceRelaxed.textContent = relaxedText(answer)
}

/** A Preset that declares no red lines is a fact worth printing, not an empty box. */
function presetEmptyRow() {
  const row = document.createElement('li')
  row.className = 'rule rule-empty'
  row.textContent = 'This Preset declares no red lines, so nothing here can be relaxed.'
  return row
}

/** One observed tool call: when, who, what, and what a `before` hook would have made of it. */
function auditRow(entry) {
  const row = document.createElement('li')
  row.className = 'audit-entry'
  row.dataset.verdict = entry.verdict
  row.dataset.rule = entry.rule ?? ''
  const verdict = entry.verdict === 'pass' ? 'observed' : `${entry.verdict} ${entry.rule ?? ''}`.trim()
  row.textContent = `${entry.at} · ${entry.agent} · ${entry.summary} · ${verdict}`
  return row
}

/** Draws what `agent.tool.after` recorded, newest first. An empty list says so. */
function renderAudit(entries) {
  const list = Array.isArray(entries) ? entries : []
  if (list.length === 0) {
    const row = document.createElement('li')
    row.className = 'audit-entry audit-empty'
    row.textContent = 'No tool call has been observed in this worker start.'
    redlineAudit.replaceChildren(row)
    return
  }
  redlineAudit.replaceChildren(...list.map(auditRow))
}

/**
 * What the judgements read (Spec §4.7.2 rule 2): the workspace root and the branches known to have
 * an upstream. A person seeing a force-push refused needs this to see why.
 */
function renderRedLineCache(cache) {
  const root = cache?.workspaceRoot ?? 'no workspace'
  const branch = cache?.currentBranch ?? 'no branch'
  const upstream = Array.isArray(cache?.upstreamBranches) ? cache.upstreamBranches : []
  redlineCache.textContent =
    upstream.length === 0
      ? `${root} · ${branch} · no branch has an upstream`
      : `${root} · ${branch} · upstream: ${upstream.join(', ')}`
}

/** Turns one Preset rule off or on, then redraws from the worker: a switch nothing re-read lies. */
async function setRuleEnabled(id, enabled) {
  redlineNote.textContent = 'Working…'
  try {
    renderRedLines(await orca.plugin.request('hooks.preset.set', { id, enabled }))
    redlineNote.textContent = enabled ? `${id} is enforced again` : `${id} is relaxed`
  } catch (error) {
    redlineNote.textContent = `Could not change ${id} · ${error.code ?? 'error'}`
    return
  }
  await refreshAudit()
}

async function refreshAudit() {
  try {
    const answer = await orca.plugin.request('hooks.audit')
    renderAudit(answer?.entries)
  } catch (error) {
    redlineNote.textContent = `Audit unavailable · ${error.code ?? 'error'}`
  }
}

/** Reads the red lines, the audit and the cache: the three readings the Settings Tab draws. */
async function refreshRedLines() {
  try {
    renderRedLines(await orca.plugin.request('hooks.redlines'))
  } catch (error) {
    redlineNote.textContent = `Red lines unavailable · ${error.code ?? 'error'}`
    return
  }
  await refreshAudit()
  try {
    renderRedLineCache(await orca.plugin.request('hooks.cache.get'))
  } catch (error) {
    redlineNote.textContent = `Red-line cache unavailable · ${error.code ?? 'error'}`
  }
}

/**
 * Draws one Tab and hides the other four. `remember` asks the worker to keep the pick; `focus`
 * puts keyboard focus there, which is what pressing the status bar item asks the console to do.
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
    orca.plugin
      .request('console.tab.set', { tab })
      .catch((error) => setNote(`Tab not saved · ${error.code ?? 'error'}`))
  }
  if (options.focus) {
    window.focus()
    tabs.find((button) => button.dataset.tab === tab)?.focus()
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

/**
 * The manual refresh: re-asks the worker for the remembered Tab and for its liveness, then for the
 * queue and the Acceptance. Nothing here ever asks the worker to redraw the status bar.
 */
async function refreshConsole() {
  setNote('Checking…')
  try {
    const stored = await orca.plugin.request('console.tab.get')
    selectTab(stored.tab)
    const status = await orca.plugin.request('status.get')
    setWorker('ready', `Worker ready · start ${status.activationCount}`)
    await refreshQueue()
    await refreshAcceptance()
    await refreshMcpStatus()
    await refreshRedLines()
    await refreshProjectsRoot()
    await refreshEpisodes()
    setNote('Checked just now')
  } catch (error) {
    markUnavailable(error)
    setNote('')
  }
}

for (const button of tabs) {
  button.addEventListener('click', () => selectTab(button.dataset.tab, { remember: true }))
  button.addEventListener('keydown', onTabKeydown)
}
refresh.addEventListener('click', () => void refreshConsole())
acceptanceRerun.addEventListener('click', () => void rerunGates())
acceptanceDesk.addEventListener('click', () => void openReviewDesk())
projectsRootSave.addEventListener('click', () => void saveProjectsRoot())
projectsRootScan.addEventListener('click', () => void scanProjectsRoot())

// The status bar item's command stores Queue and posts it, so an open console follows the press —
// and reads the queue again, because the press may be exactly what a person wants to see.
orca.plugin.on('console.tab', (payload) => {
  if (!payload || typeof payload.tab !== 'string') return
  selectTab(payload.tab, { focus: payload.focus !== false })
  if (payload.tab === 'episodes') void refreshEpisodes()
  if (payload.tab === 'queue') void refreshQueue()
  if (payload.tab === 'acceptance') void refreshAcceptance()
  if (payload.tab === 'acceptance' || payload.tab === 'settings') void refreshRedLines()
})

// The worker posts the queue whenever a Job starts, settles or is let go; the Tab redraws from it.
orca.plugin.on('queue.changed', (payload) => {
  if (payload && typeof payload === 'object') renderQueue(payload)
})

// The worker posts MCP status when a port conflict or listener error happens (Spec §4.6.3).
orca.plugin.on('mcp.status', (payload) => {
  renderMcpStatus(payload)
})

// Draw the first Tab before the worker answers, then read everything the Tabs need in one pass.
selectTab(FIRST_TAB)
void refreshConsole()
