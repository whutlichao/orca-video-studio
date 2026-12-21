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
    this.document = null
    this.hidden = 'hidden' in attributes
    this.tabIndex = 0
    this.textContent = ''
    this.dataset = {}
    this.listeners = new Map()
    for (const [name, value] of Object.entries(attributes)) {
      if (!name.startsWith('data-')) continue
      const key = name.slice('data-'.length).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())
      this.dataset[key] = value
    }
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
  return {
    activeElement: null,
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
}

/** Lets the worker answers the script asked for land, the way a frame's microtasks do. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

/** The Tabs whose panel is showing. */
const shown = (console) =>
  console.panels.filter((panel) => !panel.hidden).map((panel) => panel.dataset.tab)

/** Runs the page's script against the stand-in document, as the frame runs it on load. */
function loadConsole(storedTab = 'episodes') {
  const requests = []
  const posts = new Map()
  let tab = storedTab

  const tabElements = tabs.map((attributes) => new Element('button', attributes))
  const panelElements = panels.map((attributes) => new Element('section', attributes))
  const byId = new Map()
  for (const id of ['refresh', 'worker', 'worker-dot', 'note']) {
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

  // One read of the Tab and one liveness answer on open, and again on the press.
  assert.deepEqual(
    console.requests.map((request) => request.name),
    ['console.tab.get', 'status.get', 'console.tab.get', 'status.get']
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
  // Light and dark both come from Orca's own variables, never from a fixed colour (T10).
  assert.match(css, /var\(--orca-background\)/)
  assert.doesNotMatch(css, /#[0-9a-fA-F]{3,8}\b|rgb\(|hsl\(/)
})
