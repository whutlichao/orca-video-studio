/* global orca */
// The console at M0: five Tabs, each an empty state, over the Tab a person left open (Spec §4.10).
// Nothing here reads an Episode or writes any file. The worker owns the remembered Tab and the
// status bar item; this page only asks for the Tab, draws it, and tells the worker what was picked.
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
 * The manual refresh: re-asks the worker for the remembered Tab and for its liveness. M0 has no
 * data behind the Tabs yet, and nothing here ever asks the worker to redraw the status bar.
 */
async function refreshConsole() {
  setNote('Checking…')
  try {
    const stored = await orca.plugin.request('console.tab.get')
    selectTab(stored.tab)
    const status = await orca.plugin.request('status.get')
    setWorker('ready', `Worker ready · start ${status.activationCount}`)
    await refreshQueue()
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

// The status bar item's command stores Queue and posts it, so an open console follows the press —
// and reads the queue again, because the press may be exactly what a person wants to see.
orca.plugin.on('console.tab', (payload) => {
  if (!payload || typeof payload.tab !== 'string') return
  selectTab(payload.tab, { focus: payload.focus !== false })
  if (payload.tab === 'queue') void refreshQueue()
})

// The worker posts the queue whenever a Job starts, settles or is let go; the Tab redraws from it.
orca.plugin.on('queue.changed', (payload) => {
  if (payload && typeof payload === 'object') renderQueue(payload)
})

// Draw the first Tab before the worker answers, then move to the one it remembered.
selectTab(FIRST_TAB)
orca.plugin.request('console.tab.get').then(
  (stored) => selectTab(stored.tab),
  (error) => markUnavailable(error)
)
orca.plugin.request('status.get').then(
  (status) => setWorker('ready', `Worker ready · start ${status.activationCount}`),
  (error) => markUnavailable(error)
)
void refreshQueue()
