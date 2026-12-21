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

// The status bar item's command stores Queue and posts it, so an open console follows the press.
orca.plugin.on('console.tab', (payload) => {
  if (!payload || typeof payload.tab !== 'string') return
  selectTab(payload.tab, { focus: payload.focus !== false })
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
