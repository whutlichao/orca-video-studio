// The console's whole job at M0: hold the empty state and report whether the worker answered.
// The five tabs, the Episode list and the queue land with M0-3 and M1.
const dot = document.getElementById('worker-dot')
const label = document.getElementById('worker')

function setWorker(state, text) {
  dot.dataset.state = state
  label.textContent = text
}

// Typed by src/protocol.ts; starts the worker if it is not running.
orca.plugin.request('status.get').then(
  (status) => setWorker('ready', `Worker ready · start ${status.activationCount}`),
  (error) => setWorker('down', `Worker unavailable · ${error.code}`)
)
