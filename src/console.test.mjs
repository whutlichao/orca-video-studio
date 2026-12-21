// T8 at the console panel's seam: the html page a person sees. `orca plugin test` runs this in
// plain Node, which has no DOM, so a stand-in document is built from the page's own markup and the
// real console.js runs against it the way the frame runs it on load. The pixel half of §4.10 —
// readable at 360px in light and dark — is `orca plugin shot`; the CSS checks here only hold the
// layout decision that makes those shots possible.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'

const page = readFileSync(new URL('./console.html', import.meta.url), 'utf8')
const script = readFileSync(new URL('./console.js', import.meta.url), 'utf8')
const css = readFileSync(new URL('./skeleton.css', import.meta.url), 'utf8')

/** Spec §4.10's five Tabs, in the order the console draws them. */
const TABS = ['episodes', 'pipeline', 'queue', 'acceptance', 'settings']

/** The glossary words (GLOSSARY.md) each Tab's empty state has to use to say what it holds. */
const TERMS = {
  episodes: ['Episode', 'Stage'],
  pipeline: ['Stage', 'Stage State'],
  queue: ['Job', 'Port'],
  acceptance: ['Acceptance', 'Gate'],
  settings: ['Preset']
}

/** `name="value"` pairs of one start tag; a bare `hidden` is read separately. */
function attributesOf(source) {
  const attributes = {}
  for (const match of source.matchAll(/([A-Za-z-]+)="([^"]*)"/g)) attributes[match[1]] = match[2]
  return attributes
}

/** What a person reads in a tag: its nested tags and any preformatted whitespace dropped. */
function textOf(source) {
  return source
    .replace(/<[^>]*>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, ' ')
    .trim()
}

/** Elements of one tag that carry `role`, in page order, as their attributes and their text. */
function elementsWithRole(tag, role) {
  const pattern = new RegExp(`<${tag}\\b([^>]*\\brole="${role}"[^>]*)>([\\s\\S]*?)</${tag}>`, 'g')
  return [...page.matchAll(pattern)].map((match) => ({
    ...attributesOf(match[1]),
    hidden: /\bhidden\b/.test(match[1]),
    text: textOf(match[2])
  }))
}

const tabs = elementsWithRole('button', 'tab')
const panels = elementsWithRole('section', 'tabpanel')

/**
 * One element of the stand-in document, with the parts console.js touches: attributes, `dataset`,
 * `hidden`, listeners, `textContent` and `focus()`.
 */
class Element {
  constructor(tagName, attributes = {}) {
    this.tagName = tagName
    this.attributes = { ...attributes }
    this.children = []
    this.className = ''
    this.disabled = false
    this.document = null
    this.hidden = 'hidden' in attributes
    this.tabIndex = 0
    this.ownText = ''
    this.dataset = {}
    this.listeners = new Map()
    for (const [name, value] of Object.entries(attributes)) {
      if (!name.startsWith('data-')) continue
      const key = name.slice('data-'.length).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())
      this.dataset[key] = value
    }
  }

  /** What a person reads in the element: its own text, or the text of what it holds. */
  get textContent() {
    if (this.children.length === 0) return this.ownText
    return this.children.map((child) => child.textContent).join(' ')
  }

  set textContent(text) {
    this.ownText = String(text ?? '')
    this.children = []
  }

  appendChild(child) {
    child.document = this.document
    this.children.push(child)
    return child
  }

  replaceChildren(...children) {
    this.children = []
    for (const child of children) this.appendChild(child)
  }

  /** The element and everything inside it, in document order, for queries this stand-in lacks. */
  descendants() {
    return this.children.flatMap((child) => [child, ...child.descendants()])
  }

  setAttribute(name, value) {
    this.attributes[name] = String(value)
    if (name === 'hidden') this.hidden = true
  }

  getAttribute(name) {
    return name in this.attributes ? this.attributes[name] : null
  }

  addEventListener(type, handler) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), handler])
  }

  /** One listener call, shaped as the frame's DOM fires it. */
  fire(type, event = {}) {
    for (const handler of this.listeners.get(type) ?? []) {
      handler({ type, target: this, currentTarget: this, preventDefault() {}, ...event })
    }
  }

  focus() {
    if (this.document) this.document.activeElement = this
  }
}

/**
 * The page as a document: ids by `getElementById`, and the two `role` + `data-tab` queries the
 * script makes. Anything else the script asks for fails loudly instead of silently answering [].
 */
function documentFor(elements, byId) {
  const document = {
    activeElement: null,
    createElement(tagName) {
      const element = new Element(tagName)
      element.document = document
      return element
    },
    getElementById(id) {
      const element = byId.get(id)
      if (!element) throw new Error(`console.js asked for #${id}, which the page does not have`)
      return element
    },
    querySelectorAll(selector) {
      const match = /^\[role="(\w+)"\]\[data-tab\]$/.exec(selector)
      if (!match) throw new Error(`console.js queried ${selector}, which this stand-in does not model`)
      return elements.filter((element) => element.attributes.role === match[1] && 'tab' in element.dataset)
    }
  }
  return document
}

/** Lets the worker answers the script asked for land, the way a frame's microtasks do. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

/** The Tabs whose panel is showing. */
const shown = (console) =>
  console.panels.filter((panel) => !panel.hidden).map((panel) => panel.dataset.tab)

/** The reading an empty queue gives, as `queue.get` answers it. */
const EMPTY_QUEUE = {
  ok: true,
  ports: [
    { port: 'tts', running: null, waiting: 0, unrecovered: false },
    { port: 'avatar-gpu', running: null, waiting: 0, unrecovered: false }
  ],
  jobs: [],
  reading: { text: 'Video Studio · Idle', tone: 'neutral', tooltip: 'Video Studio · no Job is running or queued' }
}

/** One Job of a `queue.get` answer, shaped the way src/queue.ts answers it. */
function job(id, port, state, extra = {}) {
  return {
    id,
    port,
    stage: port === 'tts' ? 'voice' : 'lip-sync',
    episode: 'ep-2026-03-launch',
    dir: '/episodes/ep-2026-03-launch',
    state,
    requestedAt: '2026-12-21T12:00:00.000Z',
    actions: ['cancel'],
    ...extra
  }
}

/** Runs the page's script against the stand-in document, as the frame runs it on load. */
function loadConsole(storedTab = 'episodes', queue = EMPTY_QUEUE) {
  const requests = []
  const posts = new Map()
  let tab = storedTab
  let queueAnswer = queue

  const tabElements = tabs.map((attributes) => new Element('button', attributes))
  const panelElements = panels.map((attributes) => new Element('section', attributes))
  const byId = new Map()
  for (const id of [
    'refresh',
    'worker',
    'worker-dot',
    'note',
    'queue-empty',
    'queue-live',
    'queue-reading',
    'queue-jobs',
    'queue-note',
    'queue-port-tts',
    'queue-port-avatar-gpu'
  ]) {
    byId.set(id, new Element(id === 'refresh' ? 'button' : 'span', { id }))
  }

  const elements = [...tabElements, ...panelElements, ...byId.values()]
  const document = documentFor(elements, byId)
  for (const element of elements) element.document = document

  const window = {
    focused: false,
    focus() {
      window.focused = true
    }
  }
  const orca = {
    plugin: {
      request(name, input) {
        requests.push(input === undefined ? { name } : { name, input })
        if (name === 'console.tab.get') return Promise.resolve({ tab })
        if (name === 'console.tab.set') {
          tab = input.tab
          return Promise.resolve({ tab })
        }
        if (name === 'status.get') return Promise.resolve({ activationCount: 2 })
        if (name === 'queue.get') return Promise.resolve(queueAnswer)
        if (name === 'queue.cancel' || name === 'queue.recover') {
          return Promise.resolve({ ok: true, state: name === 'queue.cancel' ? 'cancelled' : 'observing', started: null })
        }
        return Promise.reject(Object.assign(new Error(`no handler named ${name}`), { code: 'unknown_method' }))
      },
      on(event, handler) {
        posts.set(event, handler)
        return { dispose: () => posts.delete(event) }
      }
    }
  }

  runInNewContext(script, { document, window, orca })
  return {
    byId,
    document,
    panelElements,
    panels: panelElements,
    posts,
    requests,
    /** What a later `queue.get` answers, for the case that changes the queue mid-run. */
    setQueue(next) {
      queueAnswer = next
    },
    stored: () => tab,
    tabElements,
    tabs: tabElements,
    window
  }
}

test("draws Spec §4.10's five Tabs in order, each with its own empty state", () => {
  assert.deepEqual(
    tabs.map((tab) => tab.text),
    ['Episodes', 'Pipeline', 'Queue', 'Acceptance', 'Settings']
  )
  assert.deepEqual(
    panels.map((panel) => panel['data-tab']),
    TABS
  )

  for (const [index, panel] of panels.entries()) {
    const name = TABS[index]
    // The ARIA tablist wiring: each Tab names its panel, each panel names its Tab.
    assert.equal(tabs[index]['aria-controls'], panel.id, `${name} controls its panel`)
    assert.equal(panel['aria-labelledby'], tabs[index].id, `${name} is labelled by its Tab`)
    // Why it is empty and what to do next, in the glossary's words (Issue #3).
    for (const term of TERMS[name]) {
      assert.match(panel.text, new RegExp(`\\b${term}\\b`), `${name} names ${term}`)
    }
    assert.match(panel.text, /Next:/, `${name} says what to do next`)
    assert.ok(panel.text.length > 80, `${name} says why it is empty`)
  }

  // The page draws the first Tab before the worker answers, and only that one.
  assert.equal(tabs[0]['aria-selected'], 'true')
  assert.deepEqual(
    panels.filter((panel) => !panel.hidden).map((panel) => panel['data-tab']),
    ['episodes']
  )
})

test('opens on the Tab the worker remembers, and remembers each pick', async () => {
  const console = loadConsole('settings')
  await settle()
  assert.deepEqual(shown(console), ['settings'])

  const queue = console.tabs.find((tab) => tab.dataset.tab === 'queue')
  queue.fire('click')
  await settle()
  assert.deepEqual(shown(console), ['queue'])
  // The request is made inside the page's own realm, so compare its fields, not its prototype.
  assert.deepEqual(
    console.requests
      .filter((request) => request.name === 'console.tab.set')
      .map((request) => ({ name: request.name, tab: request.input.tab })),
    [{ name: 'console.tab.set', tab: 'queue' }]
  )
  // The worker keeps the pick, so the next open lands here too.
  assert.equal(console.stored(), 'queue')

  // Arrow keys walk a roving-tabindex tablist, and select as they go.
  queue.fire('keydown', { key: 'ArrowRight' })
  await settle()
  assert.deepEqual(shown(console), ['acceptance'])
  assert.equal(console.document.activeElement.dataset.tab, 'acceptance')
})

test('pressing the status bar item lands on Queue, with focus in the console', async () => {
  const console = loadConsole()
  await settle()
  assert.deepEqual(shown(console), ['episodes'])

  console.posts.get('console.tab')({ tab: 'queue', focus: true })
  await settle()
  assert.deepEqual(shown(console), ['queue'])
  assert.equal(console.document.activeElement.dataset.tab, 'queue')
  assert.equal(console.window.focused, true)
  // A post writes nothing: the worker stored the Tab before it posted.
  assert.deepEqual(
    console.requests.filter((request) => request.name === 'console.tab.set'),
    []
  )
})

test('the refresh button asks the worker again and says how it went', async () => {
  const console = loadConsole()
  await settle()

  console.byId.get('refresh').fire('click')
  await settle()

  // One read of the Tab, one liveness answer and one queue read on open, again on the press.
  assert.deepEqual(
    console.requests.map((request) => request.name),
    ['console.tab.get', 'status.get', 'queue.get', 'console.tab.get', 'status.get', 'queue.get']
  )
  assert.equal(console.byId.get('worker').textContent, 'Worker ready · start 2')
  assert.equal(console.byId.get('note').textContent, 'Checked just now')
})

test('keeps the five Tabs and their copy readable at 360px, in either theme', () => {
  // A 360px sidebar wraps the Tabs onto another row instead of truncating a label.
  assert.match(css, /\.tabs\s*{[^}]*flex-wrap:\s*wrap/)
  assert.match(css, /\.tab\s*{[^}]*white-space:\s*nowrap/)
  // No truncation, and no vertical writing that would stack one letter per line.
  assert.doesNotMatch(css, /text-overflow|line-clamp|writing-mode|vertical-rl|vertical-lr/)
  // A hidden panel is gone, even though panel layout sets display.
  assert.match(css, /\.panel\[hidden\]\s*{[^}]*display:\s*none/)
  // The Queue Tab swaps an empty state for a live one; both set display, so hidden must still win.
  assert.match(css, /\.queue-panel \[hidden\]\s*{[^}]*display:\s*none/)
  // Light and dark both come from Orca's own variables, never from a fixed colour (T10).
  assert.match(css, /var\(--orca-background\)/)
  assert.doesNotMatch(css, /#[0-9a-fA-F]{3,8}\b|rgb\(|hsl\(/)
})

/** The answer a queue whose tts run nobody can claim gives (Spec §4.10 guard 2). */
function unrecoveredQueue() {
  const running = job('run-a', 'tts', 'running', {
    startedAt: '2026-12-21T12:00:00.000Z',
    actions: ['recover', 'cancel']
  })
  return {
    ok: true,
    ports: [
      { port: 'tts', running, waiting: 1, unrecovered: true },
      { port: 'avatar-gpu', running: null, waiting: 0, unrecovered: false }
    ],
    jobs: [running, job('job-b', 'tts', 'queued', { ahead: 1 })],
    reading: {
      text: '▸ TTS 1/2 · GPU 0/0',
      tone: 'danger',
      tooltip: 'TTS has a run this restart cannot claim: recover or cancel it before running anything else there'
    }
  }
}

/** A queue with one Job waiting on a person and one that failed. */
function blockedAndFailedQueue() {
  return {
    ok: true,
    ports: [
      { port: 'tts', running: null, waiting: 0, unrecovered: false },
      { port: 'avatar-gpu', running: null, waiting: 0, unrecovered: false }
    ],
    jobs: [
      job('run-a', 'tts', 'blocked', { blockedReason: 'human-review' }),
      job('run-b', 'avatar-gpu', 'failed', { error: { kind: 'avatar-service-down', message: 'no free GPU slot' } })
    ],
    reading: { text: '▸ TTS 0/1 · GPU 0/1', tone: 'danger', tooltip: 'failed: avatar-service-down' }
  }
}

test('the Queue Tab draws the two machine-level Ports and one row per Job', async () => {
  const console = loadConsole('queue', unrecoveredQueue())
  await settle()

  // The empty state gives way to the live one; there is something to draw now.
  assert.equal(console.byId.get('queue-empty').hidden, true)
  assert.equal(console.byId.get('queue-live').hidden, false)
  // Both Ports are always named, so the two shared resources are visible even when idle.
  assert.match(console.byId.get('queue-port-tts').textContent, /1 running/)
  assert.match(console.byId.get('queue-port-tts').textContent, /1 waiting/)
  assert.match(console.byId.get('queue-port-avatar-gpu').textContent, /0 running/)

  const rows = console.byId.get('queue-jobs').children
  assert.equal(rows.length, 2)
  assert.deepEqual(
    rows.map((row) => row.dataset.state),
    ['running', 'queued']
  )
  assert.match(rows[0].textContent, /voice · ep-2026-03-launch/)
  assert.match(rows[1].textContent, /1 ahead/)
})

test('an unclaimable run offers exactly recover and cancel, and each press reaches the worker', async () => {
  const console = loadConsole('queue', unrecoveredQueue())
  await settle()

  const [runningRow, queuedRow] = console.byId.get('queue-jobs').children
  const actionsOf = (row) =>
    row
      .descendants()
      .filter((element) => element.tagName === 'button')
      .map((button) => button.dataset.action)
  // Spec §4.10 guard 2: with a run nobody can claim, these two and nothing else.
  assert.deepEqual(actionsOf(runningRow), ['recover', 'cancel'])
  // A waiting Job has nothing to recover, only a way out.
  assert.deepEqual(actionsOf(queuedRow), ['cancel'])
  // Each button says what it does to which Job, so a row is more than a pair of bare verbs.
  for (const button of runningRow.descendants().filter((element) => element.tagName === 'button')) {
    assert.match(button.getAttribute('aria-label'), /voice · ep-2026-03-launch/)
  }

  const cancel = runningRow.descendants().find((element) => element.dataset.action === 'cancel')
  cancel.fire('click')
  await settle()
  const actions = () =>
    console.requests
      .filter((request) => request.name === 'queue.cancel' || request.name === 'queue.recover')
      .map((request) => ({ name: request.name, jobId: request.input.jobId }))
  assert.deepEqual(actions(), [{ name: 'queue.cancel', jobId: 'run-a' }])
  // After the answer the Tab reads the queue again: a settled Job must not linger as a ghost row.
  assert.ok(console.requests.filter((request) => request.name === 'queue.get').length >= 2)

  const recover = runningRow.descendants().find((element) => element.dataset.action === 'recover')
  recover.fire('click')
  await settle()
  assert.deepEqual(actions(), [
    { name: 'queue.cancel', jobId: 'run-a' },
    { name: 'queue.recover', jobId: 'run-a' }
  ])
})

test('pressing the status bar item lands on Queue, and the Tab draws what the worker holds now', async () => {
  const console = loadConsole('episodes', unrecoveredQueue())
  await settle()
  assert.deepEqual(shown(console), ['episodes'])

  console.posts.get('console.tab')({ tab: 'queue', focus: true })
  await settle()

  assert.deepEqual(shown(console), ['queue'])
  // The press is what asks for the queue again, so the Tab never draws a stale answer.
  assert.equal(console.requests.filter((request) => request.name === 'queue.get').length, 2)
  assert.equal(console.byId.get('queue-jobs').children.length, 2)
})

test("a blocked Job says what it waits for, and a failed one says what broke", async () => {
  const console = loadConsole('queue', blockedAndFailedQueue())
  await settle()

  const [blocked, failed] = console.byId.get('queue-jobs').children
  assert.match(blocked.textContent, /blocked/)
  assert.match(blocked.textContent, /human-review/)
  assert.match(failed.textContent, /failed/)
  assert.match(failed.textContent, /avatar-service-down/)
})

test('a queue change the worker posts redraws the Tab, and an empty queue comes back', async () => {
  const console = loadConsole('queue', unrecoveredQueue())
  await settle()
  assert.equal(console.byId.get('queue-live').hidden, false)

  console.posts.get('queue.changed')(EMPTY_QUEUE)
  await settle()

  assert.equal(console.byId.get('queue-live').hidden, true)
  assert.equal(console.byId.get('queue-empty').hidden, false)
  assert.equal(console.byId.get('queue-jobs').children.length, 0)
})
