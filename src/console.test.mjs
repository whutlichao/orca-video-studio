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

/** The MCP service the worker answers with when nothing has gone wrong yet (Spec §4.6.3). */
const STOPPED_MCP = {
  state: 'stopped',
  host: '127.0.0.1',
  port: 4739
}

/** The two sentences the red-line area must carry (Spec §4.7.2), as src/hooks.ts writes them. */
const BOUNDARY = '这是网，不是沙箱：命令经变量间接构造、或在插件看不到的终端里执行时拦不住。'
const SAVE_SCOPE = '这个 hook 只拦手动保存，不拦自动保存；因此红线不挂在这一处。'

/** One row of a `hooks.redlines` answer. */
function rule(id, layer, title, closable, extra = {}) {
  return {
    id,
    layer,
    title,
    match: `${id} match`,
    message: `${id} message: what it refuses`,
    closable,
    enabled: true,
    relaxed: false,
    ...extra
  }
}

/**
 * The red lines a worker answers for a Preset that declares one rule (Spec §4.7.1). H1–H4 and S1–S3
 * are `closable: false` on purpose: the Tab must not offer a switch the worker would refuse.
 */
const NO_RELAXED = {
  hard: [
    rule('H1', 'hard', 'Delivery 不可变', false),
    rule('H2', 'hard', '跨 workspace 写入', false),
    rule('H3', 'hard', '根目录删除', false),
    rule('H4', 'hard', '历史改写', false)
  ],
  soft: [
    rule('S1', 'soft', '按名字杀进程', false),
    rule('S2', 'soft', '未核读数宣告释放', false),
    rule('S3', 'soft', '易被回收的长驱动', false)
  ],
  preset: [rule('no-db-drop', 'preset', 'no-db-drop', true)],
  relaxed: [],
  relaxedCount: 0,
  boundary: BOUNDARY,
  saveScope: SAVE_SCOPE
}

/** The same table with two Preset rules a person has already relaxed. */
const TWO_RELAXED = {
  ...NO_RELAXED,
  preset: [
    rule('no-db-drop', 'preset', 'no-db-drop', true, { enabled: false, relaxed: true }),
    rule('no-rm-tmp', 'preset', 'no-rm-tmp', true, { enabled: false, relaxed: true })
  ],
  relaxed: ['no-db-drop', 'no-rm-tmp'],
  relaxedCount: 2
}

/** What the observation hook recorded in this worker start, newest first (Spec §4.7.1 row 3). */
const AUDIT = {
  entries: [
    {
      at: '2026-12-21T13:00:00.000Z',
      agent: 'claude',
      tool: 'Write',
      workspaceId: 'w1',
      verdict: 'deny',
      rule: 'H1',
      summary: 'Write · deliveries/v2/a.json'
    },
    {
      at: '2026-12-21T12:59:00.000Z',
      agent: 'claude',
      tool: 'Read',
      workspaceId: 'w1',
      verdict: 'pass',
      rule: null,
      summary: 'Read · src/x.ts'
    }
  ]
}

/** The readings the judgements use, as `hooks.cache.get` answers them (Spec §4.7.2 rule 2). */
const RED_LINE_CACHE = {
  workspaceRoot: '/Users/apple/workspaces/episode-w',
  currentBranch: 'main',
  upstreamBranches: ['main']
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

/**
 * The Acceptance a worker answers for one Episode whose six Gates all passed (Spec §4.10). Two
 * review items are unsigned on purpose: this is the shape the Tab must never call passed.
 */
const AWAITING_REVIEW = {
  ok: true,
  episode: { slug: 'ep-2026-03-launch', title: '三月发布', dir: '/episodes/ep-2026-03-launch' },
  preset: { id: 'chaoai-v3', version: '0.1.0' },
  gatesFile: '/episodes/ep-2026-03-launch/presets/chaoai-v3/gates/a1-a6.json',
  readings: {
    path: '/episodes/ep-2026-03-launch/qa/acceptance-readings.json',
    source: 'verify_v3_delivery.py on a synthetic fixture',
    measuredAt: '2026-12-21T13:39:00.000Z'
  },
  report: {
    verdict: 'awaiting-review',
    machinePassed: true,
    reviewSigned: false,
    blocking: [],
    gates: [
      {
        id: 'A1',
        title: '真实录屏与素材规格核验',
        severity: 'gate',
        passed: true,
        evidence: ['assets/manifest.json'],
        checks: [
          {
            metric: 'dynamicRatio',
            label: 'Dynamic recording screen-time ratio',
            unit: 'ratio',
            compare: 'min',
            threshold: 0.55,
            tolerance: 0,
            actual: 0.61,
            delta: 0.06,
            passed: true
          }
        ]
      },
      {
        id: 'A2',
        title: '3D IP 全程在线',
        severity: 'gate',
        passed: false,
        evidence: ['deliveries/render-v3-telemetry.json'],
        checks: [
          {
            metric: 'collisions',
            label: 'Bounding-box collisions',
            unit: 'count',
            compare: 'max',
            threshold: 0,
            tolerance: 0,
            actual: 3,
            delta: -3,
            passed: false
          }
        ]
      },
      { id: 'A3', title: '10fps 全片零废帧', severity: 'gate', passed: true, evidence: [], checks: [] },
      { id: 'A4', title: '荧光笔与口播同步', severity: 'gate', passed: true, evidence: [], checks: [] },
      { id: 'A5', title: '拟音毫秒级卡点', severity: 'gate', passed: true, evidence: [], checks: [] },
      { id: 'A6', title: '品牌一致性', severity: 'gate', passed: true, evidence: [], checks: [] }
    ],
    review: [
      { id: 'H1', label: '文案：观点深度与真机说服力', signed: false, signedAt: null },
      { id: 'H2', label: '脚本：四要素分镜意图', signed: false, signedAt: null },
      { id: 'H3', label: '成片：品牌辨识度', signed: false, signedAt: null }
    ]
  },
  recorded: null,
  frames: [
    { name: 'S01.png', mediaType: 'image/png', bytes: 68, dataUrl: 'data:image/png;base64,iVBORw0KGgo=' },
    { name: 'S02.png', mediaType: 'image/png', bytes: 68, dataUrl: 'data:image/png;base64,iVBORw0KGgo=' }
  ],
  unreadableFrames: [{ name: 'notes.txt', reason: 'not a png or jpeg image' }],
  reviewDesk: { url: 'http://127.0.0.1:4736' }
}

/** A machine with nothing on record: the Tab keeps its M0 empty state and says why. */
const NO_EPISODE = {
  ok: false,
  error: {
    code: 'no-episode',
    message: 'No Episode is on record yet: scan a projects folder, then the Acceptance of its first Episode lands here.'
  }
}

/** Runs the page's script against the stand-in document, as the frame runs it on load. */
function loadConsole(storedTab = 'episodes', queue = EMPTY_QUEUE, acceptance = NO_EPISODE, options = {}) {
  const requests = []
  const posts = new Map()
  const opened = []
  let tab = storedTab
  let queueAnswer = queue
  let acceptanceAnswer = acceptance
  let mcpAnswer = options.mcp ?? STOPPED_MCP
  let shellAnswer = { opened: true }
  let redLinesAnswer = options.redLines ?? NO_RELAXED
  let auditAnswer = options.audit ?? AUDIT
  const cacheAnswer = options.cache ?? RED_LINE_CACHE
  // The projects root a person configured, and the index a scan of it remembers: both are the
  // worker's answers, so the page never invents either.
  let projectsRootAnswer = options.projectsRoot ?? { saved: null, effective: null, source: 'unset' }
  let indexAnswer = options.index ?? { ok: true, index: null }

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
    'queue-port-avatar-gpu',
    'acceptance-empty',
    'acceptance-live',
    'acceptance-verdict',
    'acceptance-episode',
    'acceptance-reading',
    'acceptance-gates',
    'acceptance-review',
    'acceptance-frames',
    'acceptance-note',
    'acceptance-rerun',
    'acceptance-desk',
    'acceptance-relaxed',
    'mcp-conflict-banner',
    'mcp-conflict-title',
    'mcp-conflict-detail',
    'mcp-conflict-hint',
    'redline-boundary',
    'redline-save-scope',
    'redline-hard',
    'redline-soft',
    'redline-preset',
    'redline-audit',
    'redline-cache',
    'redline-note',
    'episodes-empty',
    'episodes-live',
    'episodes-root',
    'episodes-list',
    'episodes-note',
    'projects-root-input',
    'projects-root-save',
    'projects-root-scan',
    'projects-root-source',
    'projects-root-scan-note',
    'projects-root-note'
  ]) {
    const button = ['refresh', 'acceptance-rerun', 'acceptance-desk', 'projects-root-save', 'projects-root-scan']
    let tag = 'div'
    if (id === 'projects-root-input') tag = 'input'
    else if (button.includes(id)) tag = 'button'
    const attrs = id === 'mcp-conflict-banner' || id === 'episodes-live' ? { id, hidden: '' } : { id }
    const element = new Element(tag, attrs)
    // A stand-in input holds what a person typed, the way the frame's element does.
    if (tag === 'input') element.value = ''
    byId.set(id, element)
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
  const shell =
    options.desktop === false
      ? {}
      : {
          openExternal(url) {
            opened.push(url)
            return Promise.resolve(shellAnswer)
          }
        }
  const orca = {
    shell,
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
        if (name === 'mcp.status') return Promise.resolve(mcpAnswer)
        if (name === 'queue.cancel' || name === 'queue.recover') {
          return Promise.resolve({ ok: true, state: name === 'queue.cancel' ? 'cancelled' : 'observing', started: null })
        }
        if (name === 'acceptance.get' || name === 'acceptance.judge') return Promise.resolve(acceptanceAnswer)
        if (name === 'hooks.redlines') return Promise.resolve(redLinesAnswer)
        if (name === 'settings.projectsRoot.get') return Promise.resolve(projectsRootAnswer)
        if (name === 'settings.projectsRoot.set') {
          const path = String(input?.path ?? '').trim()
          projectsRootAnswer =
            path === '' ? { saved: null, effective: null, source: 'unset' } : { saved: path, effective: path, source: 'settings' }
          return Promise.resolve(projectsRootAnswer)
        }
        if (name === 'index.list') return Promise.resolve(indexAnswer)
        if (name === 'index.scan') {
          const scan =
            options.scan ?? {
              ok: false,
              error: { code: 'index-root-missing', message: 'no projects root was given to scan' }
            }
          if (scan.ok) indexAnswer = scan
          return Promise.resolve(scan)
        }
        if (name === 'hooks.audit') return Promise.resolve(auditAnswer)
        if (name === 'hooks.cache.get') return Promise.resolve(cacheAnswer)
        if (name === 'hooks.preset.set') {
          const target = redLinesAnswer.preset.find((entry) => entry.id === input.id)
          if (!target) {
            return Promise.reject(Object.assign(new Error('no such rule'), { code: 'invalid_params' }))
          }
          const preset = redLinesAnswer.preset.map((entry) =>
            entry.id === input.id
              ? { ...entry, enabled: input.enabled, relaxed: !input.enabled }
              : entry
          )
          const relaxed = preset.filter((entry) => entry.relaxed).map((entry) => entry.id)
          redLinesAnswer = { ...redLinesAnswer, preset, relaxed, relaxedCount: relaxed.length }
          return Promise.resolve(redLinesAnswer)
        }
        if (name === 'acceptance.sign') {
          if (!acceptanceAnswer.ok) return Promise.reject(Object.assign(new Error('no Episode'), { code: 'no-episode' }))
          const review = acceptanceAnswer.report.review.map((item) =>
            item.id === input.item ? { ...item, signed: input.signed, signedAt: input.signed ? '2026-12-21T13:40:00.000Z' : null } : item
          )
          acceptanceAnswer = {
            ...acceptanceAnswer,
            report: {
              ...acceptanceAnswer.report,
              review,
              reviewSigned: review.every((item) => item.signed),
              verdict: review.every((item) => item.signed) ? 'passed' : 'awaiting-review'
            }
          }
          return Promise.resolve({ ok: true, item: input.item, signed: input.signed })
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
    opened,
    panelElements,
    panels: panelElements,
    posts,
    requests,
    /** What a later `queue.get` answers, for the case that changes the queue mid-run. */
    setQueue(next) {
      queueAnswer = next
    },
    /** What a later `mcp.status` answers, for the case that clears the banner mid-run. */
    setMcp(next) {
      mcpAnswer = next
    },
    /** What a later `acceptance.get` answers, for the case that changes the Episode mid-run. */
    setAcceptance(next) {
      acceptanceAnswer = next
    },
    /** What a later `hooks.redlines` answers, for the case that changes the switches mid-run. */
    setRedLines(next) {
      redLinesAnswer = next
    },
    /** What a later `hooks.audit` answers, for the case that records a call mid-run. */
    setAudit(next) {
      auditAnswer = next
    },
    /** What the browser says when asked to open the Review Desk, for the refusal cases. */
    setShellAnswer(next) {
      shellAnswer = next
    },
    stored: () => tab,
    tabElements,
    tabs: tabElements,
    acceptance: () => acceptanceAnswer,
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

  // One read of the Tab, one liveness answer, one queue read, one Acceptance read, one MCP status
  // read, the red-line area's three reads, the projects root and the index that scan remembers on
  // open — and the same again on the press.
  assert.deepEqual(
    console.requests.map((request) => request.name),
    [
      'console.tab.get',
      'status.get',
      'queue.get',
      'acceptance.get',
      'mcp.status',
      'hooks.redlines',
      'hooks.audit',
      'hooks.cache.get',
      'settings.projectsRoot.get',
      'index.list',
      'console.tab.get',
      'status.get',
      'queue.get',
      'acceptance.get',
      'mcp.status',
      'hooks.redlines',
      'hooks.audit',
      'hooks.cache.get',
      'settings.projectsRoot.get',
      'index.list'
    ]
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
  // Same for the Settings Tab's MCP conflict banner.
  assert.match(css, /\.settings-panel \[hidden\]\s*{[^}]*display:\s*none/)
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

// --- the Acceptance Tab (Spec §4.10, T5, T10) ------------------------------------------------

/** The Gate rows the Tab drew, in the order the worker answered them. */
const gateRows = (console) => console.byId.get('acceptance-gates').children

/** One check row, found by the Gate and the metric it compares. */
function checkRow(console, gateId, metric) {
  const gate = gateRows(console).find((row) => row.dataset.gate === gateId)
  return gate?.descendants().find((row) => row.dataset.metric === metric)
}

/** The review row of one human item, in the row a person presses. */
const reviewRow = (console, item) =>
  console.byId.get('acceptance-review').children.find((row) => row.dataset.item === item)

test('the Acceptance Tab draws every Gate with its threshold and reading, and never says passed unsigned', async () => {
  const console = loadConsole('acceptance', EMPTY_QUEUE, AWAITING_REVIEW)
  await settle()

  assert.deepEqual(shown(console), ['acceptance'])
  // The empty state gives way to the live panel, within the same Tab.
  assert.equal(console.byId.get('acceptance-empty').hidden, true)
  assert.equal(console.byId.get('acceptance-live').hidden, false)

  assert.equal(gateRows(console).length, 6)
  assert.deepEqual(
    gateRows(console).map((row) => row.dataset.gate),
    ['A1', 'A2', 'A3', 'A4', 'A5', 'A6']
  )
  assert.deepEqual(
    gateRows(console).map((row) => row.dataset.passed),
    ['true', 'false', 'true', 'true', 'true', 'true']
  )
  assert.match(gateRows(console)[0].textContent, /真实录屏与素材规格核验/)

  // One reading, its bound and the room left: what the ticket asks each Gate row to carry.
  const ratio = checkRow(console, 'A1', 'dynamicRatio')
  assert.match(ratio.textContent, /61\.0%/)
  assert.match(ratio.textContent, /≥ 55\.0%/)
  assert.match(ratio.textContent, /\+6\.0%/)
  // A ceiling reads the other way, and a shortfall is signed so a red row cannot read like a pass.
  const collisions = checkRow(console, 'A2', 'collisions')
  assert.match(collisions.textContent, /≤ 0/)
  assert.match(collisions.textContent, /-3|−3/)

  // The ticket's hard criterion, at the panel: six machine Gates passing is not an Acceptance.
  assert.match(console.byId.get('acceptance-verdict').textContent, /Awaiting review/)
  assert.doesNotMatch(console.byId.get('acceptance-verdict').textContent, /^Passed/)
  assert.match(console.byId.get('acceptance-episode').textContent, /ep-2026-03-launch · chaoai-v3 0\.1\.0/)
  assert.match(console.byId.get('acceptance-reading').textContent, /verify_v3_delivery\.py on a synthetic fixture/)
})

test('signing every review item is what turns the Tab from awaiting review into passed', async () => {
  const console = loadConsole('acceptance', EMPTY_QUEUE, AWAITING_REVIEW)
  await settle()
  assert.match(console.byId.get('acceptance-verdict').textContent, /Awaiting review/)

  assert.deepEqual(
    console.byId.get('acceptance-review').children.map((row) => row.dataset.item),
    ['H1', 'H2', 'H3']
  )
  for (const item of ['H1', 'H2', 'H3']) {
    const button = reviewRow(console, item).descendants().find((element) => element.dataset.action === 'sign')
    assert.ok(button, `${item} offers a Sign action`)
    assert.match(button.getAttribute('aria-label'), new RegExp(item))
    button.fire('click')
    await settle()
  }

  // Each press reached the worker, in the order a person made them.
  assert.deepEqual(
    console.requests
      .filter((request) => request.name === 'acceptance.sign')
      .map((request) => ({ item: request.input.item, signed: request.input.signed })),
    [
      { item: 'H1', signed: true },
      { item: 'H2', signed: true },
      { item: 'H3', signed: true }
    ]
  )
  // And the Tab redrew from the worker, so it says passed only once every item is signed.
  assert.match(console.byId.get('acceptance-verdict').textContent, /^Passed/)
  assert.deepEqual(
    console.byId.get('acceptance-review').children.map((row) => row.dataset.signed),
    ['true', 'true', 'true']
  )
})

test('a frame is an inline data-URL image, and one that does not decode falls back to the Review Desk', async () => {
  const console = loadConsole('acceptance', EMPTY_QUEUE, AWAITING_REVIEW)
  await settle()

  const figures = console.byId.get('acceptance-frames').children
  // Two frames the worker could read, plus the file it could not: every one of them is named.
  assert.equal(figures.length, 3)

  const image = figures[0].descendants().find((element) => element.tagName === 'img')
  // D2: the HTML panel draws a data URL, which is the whole reason this Tab is a page.
  assert.match(image.src, /^data:image\/png;base64,/)
  assert.equal(image.alt, 'S01.png')
  const fallback = figures[0].descendants().find((element) => element.className === 'frame-fallback')
  assert.equal(fallback.hidden, true)

  // D2 says the failure is silent, so the page checks the decoded pixels itself.
  image.complete = true
  image.naturalWidth = 320
  image.fire('load')
  assert.equal(fallback.hidden, true)

  const second = figures[1].descendants().find((element) => element.tagName === 'img')
  second.complete = true
  second.naturalWidth = 0
  second.fire('load')
  const secondFallback = figures[1].descendants().find((element) => element.className === 'frame-fallback')
  assert.equal(secondFallback.hidden, false)
  assert.match(secondFallback.textContent, /S02\.png/)
  assert.match(secondFallback.textContent, /Review Desk/)

  // A file that was never an image says so, with the reason the worker gave.
  assert.match(figures[2].textContent, /notes\.txt/)
  assert.match(figures[2].textContent, /not a png or jpeg image/)
})

test("the Open Review Desk button opens the address the worker names, never one of its own", async () => {
  const console = loadConsole('acceptance', EMPTY_QUEUE, AWAITING_REVIEW)
  await settle()

  console.byId.get('acceptance-desk').fire('click')
  await settle()
  // The address comes from the answer, so the page carries no port and no host of its own.
  assert.deepEqual(console.opened, ['http://127.0.0.1:4736'])
  assert.equal(console.byId.get('acceptance-note').textContent, '')

  // A person who cancels, or a hidden window, leaves a readable way to open it by hand.
  console.setShellAnswer({ opened: false, reason: 'consent-unavailable' })
  console.byId.get('acceptance-desk').fire('click')
  await settle()
  assert.match(console.byId.get('acceptance-note').textContent, /http:\/\/127\.0\.0\.1:4736/)
  assert.match(console.byId.get('acceptance-note').textContent, /consent-unavailable/)
})

test('a panel with no desktop shell says how to open the Review Desk by hand', async () => {
  const console = loadConsole('acceptance', EMPTY_QUEUE, AWAITING_REVIEW, { desktop: false })
  await settle()

  console.byId.get('acceptance-desk').fire('click')
  await settle()
  assert.deepEqual(console.opened, [])
  assert.match(console.byId.get('acceptance-note').textContent, /http:\/\/127\.0\.0\.1:4736/)
  assert.match(console.byId.get('acceptance-note').textContent, /desktop/)
})

test('Rerun Gates judges again and the Tab redraws from the recorded answer', async () => {
  const console = loadConsole('acceptance', EMPTY_QUEUE, AWAITING_REVIEW)
  await settle()

  console.byId.get('acceptance-rerun').fire('click')
  await settle()

  assert.equal(console.requests.filter((request) => request.name === 'acceptance.judge').length, 1)
  assert.ok(console.requests.filter((request) => request.name === 'acceptance.get').length >= 2)
})

test('a machine with nothing on record keeps the empty state and says why', async () => {
  const console = loadConsole('acceptance', EMPTY_QUEUE, NO_EPISODE)
  await settle()

  assert.equal(console.byId.get('acceptance-empty').hidden, false)
  assert.equal(console.byId.get('acceptance-live').hidden, true)
  assert.match(console.byId.get('acceptance-note').textContent, /No Episode is on record yet/)
})

test('keeps the Acceptance Tab readable at 360px, thumbnails included', () => {
  // The panel column is capped like the Queue's, and scrolls inside itself rather than sideways.
  assert.match(css, /\.acceptance-panel\s*{[^}]*width:\s*min\(100%,\s*340px\)/)
  assert.match(css, /\.acceptance-panel\s*{[^}]*overflow-y:\s*auto/)
  // The empty state and the live panel both set display, so hidden has to outrank them.
  assert.match(css, /\.acceptance-panel \[hidden\]\s*{[^}]*display:\s*none/)
  // A frame never widens the column, and a long metric label breaks instead of being cut off.
  assert.match(css, /\.frame-image\s*{[^}]*max-width:\s*100%/)
  assert.match(css, /\.gate-check\s*{[^}]*overflow-wrap:\s*anywhere/)
  assert.match(css, /\.review-label\s*{[^}]*overflow-wrap:\s*anywhere/)
})

test('Settings Tab banner shows port, pid, command and hint on MCP port_conflict and hides when clear', async () => {
  const conflict = {
    state: 'conflict',
    host: '127.0.0.1',
    port: 4739,
    error: {
      code: 'port_conflict',
      message: 'Port 4739 is already in use by PID 4242 (node).',
      port: 4739,
      pid: 4242,
      command: 'node',
      hint: 'Stop PID 4242 (node) manually to free port 4739.'
    }
  }
  const console = loadConsole('settings', EMPTY_QUEUE, NO_EPISODE, { mcp: conflict })
  await settle()

  assert.equal(console.byId.get('mcp-conflict-banner').hidden, false)
  assert.deepEqual(shown(console), ['settings'])
  assert.match(console.byId.get('mcp-conflict-title').textContent, /4739/)
  assert.match(console.byId.get('mcp-conflict-detail').textContent, /4739/)
  assert.match(console.byId.get('mcp-conflict-detail').textContent, /4242/)
  assert.match(console.byId.get('mcp-conflict-detail').textContent, /node/)
  assert.match(console.byId.get('mcp-conflict-hint').textContent, /Stop PID 4242/)

  // The worker posts the reading when the port frees: the banner goes away without a reload.
  console.posts.get('mcp.status')({ state: 'listening', host: '127.0.0.1', port: 4739, url: '' })
  await settle()
  assert.equal(console.byId.get('mcp-conflict-banner').hidden, true)
})

/** What a person reads in an element, the way the frame's `textContent` folds it. */
function text(element) {
  return element.textContent
}

/** The rows of one red-line or audit list: its direct children, in page order. */
function rowsIn(list) {
  return list.children
}

test('the Acceptance Tab always says how many Preset red lines are relaxed, including none', async () => {
  // Zero is stated, not left blank: a person has to tell "nothing was relaxed" from "not asked".
  const none = loadConsole('acceptance', EMPTY_QUEUE, AWAITING_REVIEW, { redLines: NO_RELAXED })
  await settle()
  assert.match(text(none.byId.get('acceptance-relaxed')), /有 0 条 Preset 规则已放宽/)

  const two = loadConsole('acceptance', EMPTY_QUEUE, AWAITING_REVIEW, { redLines: TWO_RELAXED })
  await settle()
  const line = text(two.byId.get('acceptance-relaxed'))
  assert.match(line, /有 2 条 Preset 规则已放宽/)
  assert.match(line, /no-db-drop/)
  assert.match(line, /no-rm-tmp/)
})

test('the Acceptance Tab carries the relaxed count even when no Episode has reached Acceptance', async () => {
  const console = loadConsole('acceptance', EMPTY_QUEUE, NO_EPISODE, { redLines: TWO_RELAXED })
  await settle()
  // The empty state stays, and the count is still there: the line is not part of either state.
  assert.equal(console.byId.get('acceptance-empty').hidden, false)
  assert.match(text(console.byId.get('acceptance-relaxed')), /有 2 条 Preset 规则已放宽/)
})

test('the Settings Tab draws H1–H4 and S1–S3 as locked, names the boundary, and toggles a Preset rule', async () => {
  const console = loadConsole('settings')
  await settle()

  const hard = rowsIn(console.byId.get('redline-hard'))
  assert.deepEqual(
    hard.map((row) => row.dataset.rule),
    ['H1', 'H2', 'H3', 'H4']
  )
  // A hard red line is drawn as locked and offers no switch at all.
  assert.deepEqual(
    hard.map((row) => row.dataset.layer),
    ['hard', 'hard', 'hard', 'hard']
  )
  assert.equal(
    hard.some((row) => row.children.some((child) => child.className === 'rule-toggle')),
    false,
    'a hard red line must have no switch'
  )
  assert.match(text(hard[0]), /locked/)

  const soft = rowsIn(console.byId.get('redline-soft'))
  assert.deepEqual(
    soft.map((row) => row.dataset.rule),
    ['S1', 'S2', 'S3']
  )
  assert.equal(
    soft.some((row) => row.children.some((child) => child.className === 'rule-toggle')),
    false,
    'a soft red line warns and has no switch either'
  )

  // 「这是网，不是沙箱」 and the reason a save is only a prompt, both on screen.
  assert.match(text(console.byId.get('redline-boundary')), /这是网，不是沙箱/)
  assert.match(text(console.byId.get('redline-save-scope')), /只拦手动保存/)

  // The one closable rule is the Preset's, and its switch reaches the worker.
  const preset = rowsIn(console.byId.get('redline-preset'))
  assert.equal(preset.length, 1)
  assert.equal(preset[0].dataset.rule, 'no-db-drop')
  const toggle = preset[0].children.find((child) => child.className === 'rule-toggle')
  assert.ok(toggle, 'a Preset rule has a switch')
  assert.equal(toggle.getAttribute('aria-pressed'), 'true')

  toggle.fire('click')
  await settle()

  // The request is made inside the page's own realm, so compare its fields, not its prototype.
  const set = console.requests
    .filter((request) => request.name === 'hooks.preset.set')
    .map((request) => ({ name: request.name, id: request.input.id, enabled: request.input.enabled }))
  assert.deepEqual(set, [{ name: 'hooks.preset.set', id: 'no-db-drop', enabled: false }])
  // The Tab redraws from the answer, so the row now says the rule is relaxed.
  const relaxedRow = rowsIn(console.byId.get('redline-preset')).find((row) => row.dataset.rule === 'no-db-drop')
  assert.equal(relaxedRow.dataset.relaxed, 'true')
  assert.match(relaxedRow.textContent, /已放宽/)
  assert.match(text(console.byId.get('redline-note')), /no-db-drop is relaxed/)
})

test('the Settings Tab names each observed tool call, and says when there is none', async () => {
  const console = loadConsole('settings')
  await settle()

  const entries = rowsIn(console.byId.get('redline-audit'))
  assert.equal(entries.length, 2)
  assert.equal(entries[0].dataset.verdict, 'deny')
  assert.equal(entries[0].dataset.rule, 'H1')
  assert.match(entries[0].textContent, /deliveries\/v2\/a\.json/)
  assert.equal(entries[1].dataset.verdict, 'pass')
  assert.match(entries[1].textContent, /src\/x\.ts/)

  // A worker that observed nothing says so instead of drawing an empty list.
  console.setAudit({ entries: [] })
  await console.byId.get('refresh').fire('click')
  await settle()
  assert.match(text(console.byId.get('redline-audit')), /No tool call has been observed/)
})

test('the Settings Tab says what the judgements read, so a refused force-push has a reason on screen', async () => {
  const console = loadConsole('settings')
  await settle()

  const reading = text(console.byId.get('redline-cache'))
  assert.match(reading, /episode-w/)
  assert.match(reading, /main/)
  assert.match(reading, /upstream: main/)
  assert.ok(console.requests.some((request) => request.name === 'hooks.cache.get'))
})

/**
 * A workspace whose branches have no upstream is drawn as a sentence, not as an empty list: a
 * branch nobody has pushed is exactly the case H4 lets through, and the reading has to say so.
 */
test('the Settings Tab says when no branch has an upstream, instead of drawing an empty list', async () => {
  const console = loadConsole('settings', EMPTY_QUEUE, NO_EPISODE, {
    cache: { workspaceRoot: '/Users/apple/workspaces/episode-w', currentBranch: 'main', upstreamBranches: [] }
  })
  await settle()
  assert.match(text(console.byId.get('redline-cache')), /no branch has an upstream/)
})

test('keeps the red-line area readable at 360px, switches included', () => {
  assert.match(css, /\.redlines\s*{[^}]*width:\s*min\(100%,\s*340px\)/)
  assert.match(css, /\.redlines\s*{[^}]*overflow-y:\s*auto/)
  // The empty state and the live area both set display, so hidden has to outrank them.
  assert.match(css, /\.settings-panel \[hidden\]\s*{[^}]*display:\s*none/)
  // A long rule message wraps instead of widening the column or being cut off.
  assert.match(css, /\.rule-match,\s*\n?\.rule-message\s*{[^}]*overflow-wrap:\s*anywhere/)
  assert.match(css, /\.audit-entry\s*{[^}]*overflow-wrap:\s*anywhere/)
})

/**
 * The ticket's first gap: the Settings Tab is where a person names the projects folder, and the
 * page has to keep the two things above it that already worked — the port-conflict banner and the
 * red-line area with 「这是网，不是沙箱」.
 */
test('Settings offers a projects-root field, a Save and a read-only Scan above the red-line area', async () => {
  const input = page.match(/<input\b[^>]*id="projects-root-input"[^>]*>/)?.[0] ?? ''
  assert.match(input, /type="text"/, 'the field is a text input a person can type a path into')
  assert.match(page, /<button\b[^>]*id="projects-root-save"[^>]*>\s*Save\s*</)
  assert.match(page, /<button\b[^>]*id="projects-root-scan"[^>]*>[^<]*Scan[^<]*</)
  // The scan is the read-only one: the button says so, and nothing here promises a write.
  assert.match(page, /<button\b[^>]*id="projects-root-scan"[^>]*>[^<]*read-only[^<]*</)

  // The two blocks this ticket must not regress are still in the panel, banner first.
  assert.ok(page.indexOf('id="mcp-conflict-banner"') < page.indexOf('id="projects-root-input"'))
  assert.ok(page.indexOf('id="projects-root-input"') < page.indexOf('id="settings-redlines"'))

  const console = loadConsole('settings')
  await settle()
  assert.deepEqual(console.requests.filter((request) => request.name === 'settings.projectsRoot.get').length, 1)
  assert.match(text(console.byId.get('redline-boundary')), /这是网，不是沙箱/)
})

/**
 * Save is the write, and the line under it says which answer is in force — a person who typed a
 * path must be able to tell that from a path the environment supplied.
 */
test('saving a projects root names where the answer now comes from', async () => {
  const console = loadConsole('settings')
  await settle()
  assert.match(text(console.byId.get('projects-root-source')), /Nothing configured/)

  console.byId.get('projects-root-input').value = '  /tmp/projects-fixture  '
  console.byId.get('projects-root-save').fire('click')
  await settle()

  // The page trims what a person typed before it asks the worker to keep it.
  assert.deepEqual(
    console.requests
      .filter((request) => request.name === 'settings.projectsRoot.set')
      .map((request) => ({ path: String(request.input.path) })),
    [{ path: '/tmp/projects-fixture' }]
  )
  assert.match(text(console.byId.get('projects-root-source')), /Configured · \/tmp\/projects-fixture/)
  assert.match(text(console.byId.get('projects-root-note')), /Saved/)
})

/** The environment is the fallback, so the line has to be able to say so instead of "configured". */
test('a root that came from the environment reads as environment, not as a saved setting', async () => {
  const console = loadConsole('settings', EMPTY_QUEUE, NO_EPISODE, {
    projectsRoot: { saved: null, effective: '/tmp/env-projects', source: 'environment' }
  })
  await settle()
  assert.match(text(console.byId.get('projects-root-source')), /Environment · \/tmp\/env-projects/)
  // A scan of the fallback root is allowed, so the button is never dead while a root is in force.
  assert.equal(console.byId.get('projects-root-scan').disabled, false)
})

/**
 * The ticket's second half of the first gap: one press reads the folder and the Episodes Tab shows
 * what it found, without a second trip through the worker.
 */
test('the read-only Scan reads the configured folder and redraws the Episodes Tab', async () => {
  const scanned = {
    ok: true,
    index: {
      root: '/tmp/projects-fixture',
      entries: [
        { slug: 'ep-a', kind: 'episode', confidence: 'declared', evidence: ['episode.video.json'], adoptable: true },
        { slug: 'brand', kind: 'shared', confidence: 'guessed', evidence: ['brand'], marker: 'brand' }
      ],
      counts: {
        declared: 1,
        alias: 0,
        guessed: 1,
        unrecognized: 0,
        corrected: 0,
        episode: 1,
        template: 0,
        shared: 1
      }
    }
  }
  const console = loadConsole('episodes', EMPTY_QUEUE, NO_EPISODE, {
    projectsRoot: { saved: '/tmp/projects-fixture', effective: '/tmp/projects-fixture', source: 'settings' }
  })
  await settle()

  // Nothing has been scanned in this worker start, and the Tab says that instead of "no Episodes".
  assert.equal(console.byId.get('episodes-live').hidden, true)
  assert.match(text(console.byId.get('episodes-note')), /scan/i)
  assert.match(page, /id="episodes-empty"[\s\S]*?No Episodes yet/)

  const console2 = loadConsole('episodes', EMPTY_QUEUE, NO_EPISODE, {
    projectsRoot: { saved: '/tmp/projects-fixture', effective: '/tmp/projects-fixture', source: 'settings' },
    scan: scanned
  })
  await settle()
  console2.byId.get('projects-root-scan').fire('click')
  await settle()

  assert.deepEqual(
    console2.requests.filter((request) => request.name === 'index.scan').map((request) => ({ root: String(request.input.root) })),
    [{ root: '/tmp/projects-fixture' }]
  )
  // The summary counts the four confidence tiers the index uses (Spec §4.8.1).
  const summary = text(console2.byId.get('projects-root-scan-note'))
  assert.match(summary, /1 declared/)
  assert.match(summary, /1 guessed/)
  // The saved root reached the input, so a person sees what will be scanned before pressing.
  assert.equal(console2.byId.get('projects-root-input').value, '/tmp/projects-fixture')
  // And the Episodes Tab now draws what the scan read: the empty state steps aside.
  assert.equal(console2.byId.get('episodes-live').hidden, false)
  assert.match(text(console2.byId.get('episodes-list')), /ep-a/)
  assert.match(text(console2.byId.get('episodes-root')), /\/tmp\/projects-fixture/)
})

/** A scan the worker refuses is reported where a person pressed, not swallowed. */
test('a refused scan says why, and leaves the Episodes Tab as it was', async () => {
  const console = loadConsole('settings', EMPTY_QUEUE, NO_EPISODE, {
    projectsRoot: { saved: null, effective: null, source: 'unset' }
  })
  await settle()
  console.byId.get('projects-root-scan').fire('click')
  await settle()

  const note = text(console.byId.get('projects-root-note'))
  assert.match(note, /index-root-missing/)
  // Nothing was asked to scan a root the page does not have.
  assert.deepEqual(
    console.requests.filter((request) => request.name === 'index.scan'),
    []
  )
})
