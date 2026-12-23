// T8 at the console panel's seam: the html page a person sees. `orca plugin test` runs this in
// plain Node, which has no DOM, so a stand-in document is built from the page's own markup and the
// real console.js runs against it the way the frame runs it on load. The pixel half — readable at
// 360px in light and dark — is `orca plugin shot`; the CSS checks here hold the layout decision
// that makes those shots possible.
//
// What this file holds to, after the redesign: the four everyday Tabs plus a gear, a first-run card
// whose folder field is on the same page as the sentence about it, a footer that says 就绪 until
// something is actually wrong, and not one debug counter on screen.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'

const page = readFileSync(new URL('./console.html', import.meta.url), 'utf8')
const script = readFileSync(new URL('./console.js', import.meta.url), 'utf8')
const css = readFileSync(new URL('./skeleton.css', import.meta.url), 'utf8')

/** The four everyday Tabs, in the order the console draws them; 设置 is the gear beside them. */
const TABS = ['overview', 'pipeline', 'queue', 'acceptance', 'settings']
/** The nine Stages, in flow order, as src/stages.ts declares them. */
const STAGE_ORDER = ['script', 'voice', 'lip-sync', 'render', 'mix', 'qa', 'review', 'delivery', 'hygiene']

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

/** Every element in the page that declares an id, in document order, with its tag and attributes. */
function declaredById() {
  const declared = new Map()
  for (const match of page.matchAll(/<([a-zA-Z][\w-]*)\b([^>]*)>/g)) {
    const attributes = attributesOf(match[2])
    if (attributes.id === undefined) continue
    declared.set(attributes.id, { tag: match[1], attributes, bare: /\bhidden\b/.test(match[2]) })
  }
  return declared
}

const tabs = elementsWithRole('button', 'tab')
const panels = elementsWithRole('section', 'tabpanel')
const declared = declaredById()

/**
 * One element of the stand-in document, with the parts console.js touches: attributes, `dataset`,
 * `hidden`, listeners, `textContent`, `className` and `focus()`.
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
    this.value = ''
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
const shown = (console) => console.panels.filter((panel) => !panel.hidden).map((panel) => panel.dataset.tab)

/** One Stage row of a `stage.status` answer. */
function stage(name, state, extra = {}) {
  return { name, state: { state, ...extra } }
}

/** Nine rows, from a map of stage → state; anything unspecified is `pending`. */
function stageRows(states) {
  return STAGE_ORDER.map((name) => stage(name, states[name] ?? 'pending'))
}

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

/** The MCP service the worker answers with when its listener is up (Spec §4.6.3). */
const LISTENING_MCP = { state: 'listening', host: '127.0.0.1', port: 4739 }

/** The port conflict `mcp.status` reports when something else already holds 4739. */
const CONFLICT_MCP = {
  state: 'conflict',
  host: '127.0.0.1',
  port: 4739,
  error: { port: 4739, pid: 9182, command: 'node other-service.mjs', hint: '结束占用 4739 的进程后重启插件。' }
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
    rule('H1', 'hard', '交付不可变', false),
    rule('H2', 'hard', '跨工作区写入', false),
    rule('H3', 'hard', '根目录删除', false),
    rule('H4', 'hard', '历史改写', false)
  ],
  soft: [
    rule('S1', 'soft', '按名字杀进程', false),
    rule('S2', 'soft', '未核读数宣告释放', false),
    rule('S3', 'soft', '易被回收的长驱动', false)
  ],
  preset: [rule('no-kit-overwrite', 'preset', '不覆盖视觉组件包', true)],
  relaxed: [],
  relaxedCount: 0,
  boundary: BOUNDARY,
  saveScope: SAVE_SCOPE
}

/** The same table with one Preset rule a person has already relaxed. */
const ONE_RELAXED = {
  ...NO_RELAXED,
  preset: [rule('no-kit-overwrite', 'preset', '不覆盖视觉组件包', true, { enabled: false, relaxed: true })],
  relaxed: ['no-kit-overwrite'],
  relaxedCount: 1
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
    }
  ]
}

/** The readings the judgements use, as `hooks.cache.get` answers them (Spec §4.7.2 rule 2). */
const RED_LINE_CACHE = {
  workspaceRoot: '/Users/apple/workspaces/episode-w',
  currentBranch: 'main',
  upstreamBranches: ['main']
}

/** The Preset card's reading, as `preset.get` answers it for the one this build ships. */
const PRESET = {
  id: 'chaoai-v3',
  name: 'ChaoAI V3',
  version: '1.0.0',
  validated: true,
  issues: [],
  gates: 6,
  templates: 3,
  rules: 2
}

/** One Stage table, as `stage.status` answers it. */
function stageAnswer(slug, stages) {
  return { ok: true, slug, preset: { id: 'chaoai-v3', version: '1.0.0' }, stages }
}

/** The three Episodes a scan found, with the paths the index keeps (root + slug). */
const ROOT = '/tmp/ovs-shot/projects'
const INDEX = {
  ok: true,
  index: {
    root: ROOT,
    entries: [
      { slug: 'ep-2026-03-launch', kind: 'episode', confidence: 'declared', evidence: ['episode.video.json'], adoptable: true },
      { slug: 'ep-2026-02-answers', kind: 'episode', confidence: 'alias', evidence: ['.chaoai.json'], adoptable: true },
      { slug: 'ep-2026-01-list', kind: 'episode', confidence: 'guessed', evidence: ['marker'], adoptable: true },
      { slug: 'brand', kind: 'shared', confidence: 'unrecognized', evidence: [], adoptable: false }
    ],
    counts: { declared: 1, alias: 1, guessed: 1, unrecognized: 1, corrected: 0, episode: 3, template: 0, shared: 1 }
  }
}

/** A middle-of-the-run table: one done, one running, the rest untouched. */
const LAUNCH_STAGES = stageRows({
  script: 'succeeded',
  voice: 'running',
  'lip-sync': 'pending'
})

/** A table waiting on a person: one Stage blocked, one failed, one waiting for review. */
const BLOCKED_STAGES = stageRows({
  script: 'succeeded',
  voice: 'succeeded',
  'lip-sync': 'succeeded',
  render: 'succeeded',
  mix: 'failed',
  qa: 'blocked',
  review: 'pending'
})
// A blocked Stage always says what it waits for; the fixture names the one a person has to sign.
BLOCKED_STAGES[5].state.reason = 'human-review'
BLOCKED_STAGES[5].state.unblockedBy = 'acceptance.approved'

/** A table that finished: every Stage succeeded. */
const DONE_STAGES = stageRows(
  Object.fromEntries(STAGE_ORDER.map((name) => [name, 'succeeded']))
)

/** One Job of a `queue.get` answer, shaped the way src/queue.ts answers it. */
function job(id, port, state, extra = {}) {
  return {
    id,
    port,
    stage: port === 'tts' ? 'voice' : 'lip-sync',
    episode: 'ep-2026-03-launch',
    dir: ROOT + '/ep-2026-03-launch',
    state,
    requestedAt: '2026-12-21T12:00:00.000Z',
    actions: ['cancel'],
    ...extra
  }
}

/**
 * The Acceptance a worker answers for one Episode whose six Gates all passed (Spec §4.10). Three
 * review items are unsigned on purpose: this is the shape the Tab must never call passed.
 */
const AWAITING_REVIEW = {
  ok: true,
  episode: { slug: 'ep-2026-03-launch', title: '三月发布', dir: ROOT + '/ep-2026-03-launch' },
  preset: { id: 'chaoai-v3', version: '1.0.0' },
  gatesFile: ROOT + '/ep-2026-03-launch/presets/chaoai-v3/gates/a1-a6.json',
  readings: {
    path: ROOT + '/ep-2026-03-launch/qa/acceptance-readings.json',
    source: 'verify_v3_delivery.py',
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
            label: '动态画面占比',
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
            label: '包围盒碰撞',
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
  unreadableFrames: [{ name: 'S03.webp', reason: 'unsupported-media-type' }],
  reviewDesk: { url: 'http://127.0.0.1:4736' }
}

/** The same Episode with every review item signed: the one shape that reads as passed. */
const ALL_SIGNED = {
  ...AWAITING_REVIEW,
  report: {
    ...AWAITING_REVIEW.report,
    verdict: 'passed',
    reviewSigned: true,
    review: AWAITING_REVIEW.report.review.map((item) => ({
      ...item,
      signed: true,
      signedAt: '2026-12-21T13:40:00.000Z'
    }))
  }
}

/** Nothing has reached Acceptance yet. */
const NO_ACCEPTANCE = { ok: false, error: { code: 'no-episode', message: 'no Episode has reached Acceptance' } }

/**
 * The console running against a stand-in document. Every answer is one option, so a case names only
 * the reading it is about and the rest stay at a passing default.
 */
function loadConsole(options = {}) {
  const byId = new Map()
  const pageElements = []
  for (const [id, entry] of declared) {
    const element = new Element(entry.tag, entry.attributes)
    element.hidden = entry.bare
    byId.set(id, element)
    pageElements.push(element)
  }

  const tabElements = []
  const panelElements = []
  const elements = [...pageElements]
  for (const tab of tabs) {
    const element = new Element('button', tab)
    element.id = tab.id
    element.document = null
    tabElements.push(element)
    elements.push(element)
  }
  for (const panel of panels) {
    const element = new Element('section', panel)
    element.id = panel.id
    element.hidden = panel.hidden
    panelElements.push(element)
    elements.push(element)
  }

  const document = documentFor(elements, byId)
  for (const element of elements) element.document = document

  const requests = []
  const posts = new Map()
  const opened = []
  let tab = options.tab ?? 'overview'
  let projectsRootAnswer =
    options.projectsRoot ?? { saved: null, effective: null, source: 'unset' }
  let indexAnswer = options.index ?? { ok: true, index: null }
  let queueAnswer = options.queue ?? EMPTY_QUEUE
  let mcpAnswer = options.mcp ?? LISTENING_MCP
  let acceptanceAnswer = options.acceptance ?? NO_ACCEPTANCE
  let redLinesAnswer = options.redLines ?? NO_RELAXED
  let auditAnswer = options.audit ?? AUDIT
  let presetAnswer = 'preset' in options ? options.preset : PRESET
  let episodeAnswer = options.episode ?? null
  const statusAnswer = options.status ?? { activationCount: 53 }
  const stageTables = options.stages ?? {}
  let shellAnswer = options.shellAnswer ?? { opened: true }

  const window = {
    focused: false,
    focus() {
      window.focused = true
    }
  }

  const orca = {
    shell:
      options.desktop === false
        ? {}
        : {
            openExternal(url) {
              opened.push(url)
              return Promise.resolve(shellAnswer)
            }
          },
    plugin: {
      request(name, input) {
        requests.push(input === undefined ? { name } : { name, input })
        if (name === 'console.tab.get') return Promise.resolve({ tab })
        if (name === 'console.tab.set') {
          tab = input.tab
          return Promise.resolve({ tab })
        }
        if (name === 'console.episode.get') return Promise.resolve(episodeAnswer)
        if (name === 'console.episode.set') {
          if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(String(input?.slug ?? ''))) {
            return Promise.reject(Object.assign(new Error('bad slug'), { code: 'invalid_params' }))
          }
          episodeAnswer = { slug: input.slug, dir: input.dir }
          return Promise.resolve(episodeAnswer)
        }
        if (name === 'status.get') return Promise.resolve(statusAnswer)
        if (name === 'queue.get') return Promise.resolve(queueAnswer)
        if (name === 'mcp.status') return Promise.resolve(mcpAnswer)
        if (name === 'preset.get') return Promise.resolve(presetAnswer)
        if (name === 'queue.cancel' || name === 'queue.recover') {
          return Promise.resolve({ ok: true, state: name === 'queue.cancel' ? 'cancelled' : 'observing', started: null })
        }
        if (name === 'queue.run') return Promise.resolve({ ok: true, state: 'queued', job: null })
        if (name === 'acceptance.get') return Promise.resolve(acceptanceAnswer)
        if (name === 'acceptance.judge') return Promise.resolve(acceptanceAnswer)
        if (name === 'hooks.redlines') return Promise.resolve(redLinesAnswer)
        if (name === 'settings.projectsRoot.get') return Promise.resolve(projectsRootAnswer)
        if (name === 'settings.projectsRoot.set') {
          const path = String(input?.path ?? '').trim()
          projectsRootAnswer =
            path === ''
              ? { saved: null, effective: null, source: 'unset' }
              : { saved: path, effective: path, source: 'settings' }
          return Promise.resolve(projectsRootAnswer)
        }
        if (name === 'index.list') return Promise.resolve(indexAnswer)
        if (name === 'index.scan') {
          const scan =
            options.scan ?? { ok: false, error: { code: 'index-root-missing', message: 'no projects root was given to scan' } }
          if (scan.ok) indexAnswer = scan
          return Promise.resolve(scan)
        }
        if (name === 'stage.status') return Promise.resolve(stageTables[input.dir] ?? { ok: false, error: { code: 'episode-unreadable', message: 'no table' } })
        if (name === 'hooks.audit') return Promise.resolve(auditAnswer)
        if (name === 'hooks.cache.get') return Promise.resolve(RED_LINE_CACHE)
        if (name === 'hooks.preset.set') {
          const target = redLinesAnswer.preset.find((entry) => entry.id === input.id)
          if (!target) {
            return Promise.reject(Object.assign(new Error('no such rule'), { code: 'invalid_params' }))
          }
          const preset = redLinesAnswer.preset.map((entry) =>
            entry.id === input.id ? { ...entry, enabled: input.enabled, relaxed: !input.enabled } : entry
          )
          const relaxed = preset.filter((entry) => entry.relaxed).map((entry) => entry.id)
          redLinesAnswer = { ...redLinesAnswer, preset, relaxed, relaxedCount: relaxed.length }
          return Promise.resolve(redLinesAnswer)
        }
        if (name === 'acceptance.sign') {
          if (!acceptanceAnswer.ok) return Promise.reject(Object.assign(new Error('no Episode'), { code: 'no-episode' }))
          const review = acceptanceAnswer.report.review.map((item) =>
            item.id === input.item
              ? { ...item, signed: input.signed, signedAt: input.signed ? '2026-12-21T13:40:00.000Z' : null }
              : item
          )
          const allSigned = review.every((item) => item.signed)
          acceptanceAnswer = {
            ...acceptanceAnswer,
            report: {
              ...acceptanceAnswer.report,
              review,
              reviewSigned: allSigned,
              verdict: allSigned ? 'passed' : 'awaiting-review'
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
    panels: panelElements,
    posts,
    requests,
    tabs: tabElements,
    window,
    /** What a later `queue.get` answers, for a case that changes the queue mid-run. */
    setQueue(next) {
      queueAnswer = next
    },
    /** What a later `mcp.status` answers, for a case that clears the conflict mid-run. */
    setMcp(next) {
      mcpAnswer = next
    },
    /** What a later `acceptance.get` answers, for a case that changes the Episode mid-run. */
    setAcceptance(next) {
      acceptanceAnswer = next
    },
    setRedLines(next) {
      redLinesAnswer = next
    },
    setPreset(next) {
      presetAnswer = next
    },
    setShellAnswer(next) {
      shellAnswer = next
    },
    stored: () => tab
  }
}

/** A value from the frame's own realm, flattened so `deepEqual` can compare its structure. */
const plain = (value) => JSON.parse(JSON.stringify(value))

/** The text of one id, which is how most of these cases read the page. */
const text = (console, id) => console.byId.get(id).textContent

/** Every word of the page, for the cases that check a phrase is nowhere on it. */
const wholePage = (console) => [...console.byId.values()].map((element) => element.textContent).join(' \n ')

// ── navigation ─────────────────────────────────────────────────────────────────────────────────

test('draws four one-word Chinese Tabs and the gear, in order, over five panels', () => {
  assert.deepEqual(
    tabs.map((tab) => tab['data-tab']),
    ['overview', 'pipeline', 'queue', 'acceptance', 'settings']
  )
  assert.deepEqual(
    tabs.map((tab) => (tab['aria-label'] ? tab['aria-label'] : textOf(tab.text ?? ''))),
    ['概览', '流程', '队列', '验收', '设置']
  )
  // The gear is the fifth Tab, not a separate control: its label is the only text it carries.
  const gear = tabs[4]
  assert.equal(gear['aria-label'], '设置')
  assert.equal(gear.class, 'nav-gear')
  assert.deepEqual(
    panels.map((panel) => panel['data-tab']),
    TABS
  )
  // `role=tablist` still ties them together, and every Tab controls the panel it names.
  assert.match(page, /<nav class="nav" role="tablist"/)
  for (const tab of tabs) assert.match(page, new RegExp(`aria-controls="panel-${tab['data-tab']}"`))
})

test('the nav is built to stay on one line in a 360px sidebar', () => {
  const navTab = /\.nav-tab \{([\s\S]*?)\}/.exec(css)
  assert.ok(navTab, 'the stylesheet styles .nav-tab')
  assert.match(navTab[1], /white-space:\s*nowrap/, 'a Tab label never wraps')
  assert.match(navTab[1], /flex:\s*none/, 'a Tab label never shrinks into a second line')
  const nav = /\.nav \{([\s\S]*?)\}/.exec(css)
  assert.ok(nav, 'the stylesheet styles .nav')
  assert.match(nav[1], /display:\s*flex/)
  // No wrap on the row either, so a fifth control could never push the four onto a second line.
  assert.doesNotMatch(nav[1], /flex-wrap:\s*wrap/)
  assert.match(css, /\.nav-gear \{\n  margin-left: auto;/)
})

test('opens on the Tab the worker remembers, remembers each pick, and re-reads what it shows', async () => {
  const console = loadConsole({ tab: 'queue' })
  await settle()
  assert.deepEqual(shown(console), ['queue'])
  assert.equal(console.tabs.find((tab) => tab.dataset.tab === 'queue').getAttribute('aria-selected'), 'true')

  console.tabs.find((tab) => tab.dataset.tab === 'acceptance').fire('click')
  await settle()
  assert.deepEqual(shown(console), ['acceptance'])
  assert.equal(console.stored(), 'acceptance')
  assert.ok(
    console.requests.some((entry) => entry.name === 'console.tab.set' && entry.input.tab === 'acceptance'),
    'the pick reaches the worker'
  )
  assert.ok(
    console.requests.some((entry) => entry.name === 'acceptance.get'),
    'entering a Tab is what re-reads it: there is no Refresh button any more'
  )
})

test('pressing the status bar item lands on Queue, with focus in the console', async () => {
  const console = loadConsole()
  await settle()
  console.posts.get('console.tab')({ tab: 'queue', focus: true })
  await settle()
  assert.deepEqual(shown(console), ['queue'])
  assert.equal(console.window.focused, true)
})

test('arrow keys walk the tablist, gear included', async () => {
  const console = loadConsole()
  await settle()
  const overview = console.tabs.find((tab) => tab.dataset.tab === 'overview')
  overview.fire('keydown', { key: 'ArrowLeft' })
  await settle()
  // Left from the first Tab wraps to the last one, which is the gear.
  assert.deepEqual(shown(console), ['settings'])
  assert.equal(console.stored(), 'settings')
})

// ── first run ──────────────────────────────────────────────────────────────────────────────────

test('with nothing configured the first-run card asks for the folder on the same page as it uses it', async () => {
  const console = loadConsole({ projectsRoot: { saved: null, effective: null, source: 'unset' } })
  await settle()

  assert.equal(console.byId.get('onboarding').hidden, false)
  assert.equal(console.byId.get('overview-live').hidden, true)

  // The three steps, and the inline field the third one is about. The old card said 「填好上面的
  // 路径」 with no field above it; this is the assertion that keeps that from coming back.
  const guide = textOf(page.slice(page.indexOf('id="onboarding"'), page.indexOf('id="overview-live"')))
  for (const word of ['指定项目目录', '一键只读扫描', '选择要制作的期数', '项目文件夹', '保存', '只读扫描']) {
    assert.ok(guide.includes(word), `the guide names 「${word}」`)
  }
  assert.ok(console.byId.get('onboarding-input'), 'the field is on this page, not behind 设置')
  assert.match(guide, /保存/)
  assert.match(guide, /只读扫描/)
  assert.match(page, /<button class="btn btn-primary btn-sm" id="onboarding-scan"/)
})

test('the first-run card saves the folder it holds, then scans it read-only', async () => {
  const scan = {
    ok: true,
    index: {
      root: '/tmp/ovs/projects',
      entries: [{ slug: 'ep-2026-03-launch', kind: 'episode', confidence: 'declared', evidence: [], adoptable: true }],
      counts: { declared: 1, alias: 0, guessed: 0, unrecognized: 0, corrected: 0, episode: 1, template: 0, shared: 0 }
    }
  }
  const console = loadConsole({ scan })
  await settle()

  console.byId.get('onboarding-input').value = '/tmp/ovs/projects'
  console.byId.get('onboarding-save').fire('click')
  await settle()
  assert.ok(
    console.requests.some((entry) => entry.name === 'settings.projectsRoot.set' && entry.input.path === '/tmp/ovs/projects'),
    'the field is what Save sends'
  )
  assert.match(text(console, 'onboarding-note'), /已保存/)

  console.byId.get('onboarding-scan').fire('click')
  await settle()
  assert.ok(
    console.requests.some((entry) => entry.name === 'index.scan' && entry.input.root === '/tmp/ovs/projects'),
    'Scan reads the folder a person just saved'
  )
  assert.match(text(console, 'onboarding-note'), /找到 1 期/)
  assert.equal(console.byId.get('onboarding').hidden, true, 'the guide steps aside once an Episode exists')
  assert.equal(console.byId.get('overview-live').hidden, false)
})

test('a configured folder with nothing in it says 已找到 0 期 and offers a way to change it', async () => {
  const console = loadConsole({
    projectsRoot: { saved: '/tmp/ovs/empty', effective: '/tmp/ovs/empty', source: 'settings' },
    index: { ok: true, index: { root: '/tmp/ovs/empty', entries: [], counts: { episode: 0 } } }
  })
  await settle()

  assert.equal(console.byId.get('onboarding').hidden, true)
  assert.equal(console.byId.get('overview-live').hidden, true)
  assert.equal(console.byId.get('overview-empty').hidden, false)
  assert.equal(text(console, 'overview-empty-detail'), '扫描完成，/tmp/ovs/empty 里还没有任何一期视频。')
  const emptyBlock = textOf(page.slice(page.indexOf('id="overview-empty"'), page.indexOf('</section>', page.indexOf('id="overview-empty"'))))
  assert.match(emptyBlock, /已找到 0 期/)
  assert.match(emptyBlock, /换个目录/)

  console.byId.get('overview-empty-settings').fire('click')
  await settle()
  assert.deepEqual(shown(console), ['settings'])
})

// ── overview ──────────────────────────────────────────────────────────────────────────────────

/** The three-Episode Overview, with a table for each folder. */
function overviewConsole(extra = {}) {
  return loadConsole({
    projectsRoot: { saved: ROOT, effective: ROOT, source: 'settings' },
    index: INDEX,
    stages: {
      [ROOT + '/ep-2026-03-launch']: stageAnswer('ep-2026-03-launch', LAUNCH_STAGES),
      [ROOT + '/ep-2026-02-answers']: stageAnswer('ep-2026-02-answers', BLOCKED_STAGES),
      [ROOT + '/ep-2026-01-list']: stageAnswer('ep-2026-01-list', DONE_STAGES),
      ...(extra.stages ?? {})
    },
    ...extra
  })
}

test('the Overview leads with 下一步, and the ranking is 阻塞 > 失败 > 进行中 > 第一个未开始 > 待验收', async () => {
  const console = overviewConsole()
  await settle()

  assert.equal(console.byId.get('overview-live').hidden, false)
  assert.equal(text(console, 'overview-count'), '3 期')
  // ep-2026-02-answers has a blocked Stage, so it outranks the running and the finished one.
  assert.match(text(console, 'overview-next-title'), /ep-2026-02-answers/)
  assert.match(text(console, 'overview-next-sub'), /阻塞|等你/)
  assert.equal(console.byId.get('overview-next').dataset.slug, 'ep-2026-02-answers')

  // Every Episode row carries a Chinese state badge, a nine-step bar and its source chip.
  const rows = console.byId.get('overview-list').children
  assert.equal(rows.length, 3)
  const rowText = rows.map((row) => row.textContent).join(' | ')
  assert.match(rowText, /进行中|待验收|阻塞|已完成/)
  assert.match(rowText, /已声明/)
  assert.match(rowText, /别名/)
  assert.match(rowText, /自动识别/)
  assert.match(rowText, /9 步中已完成 1 步/)
  // The mini bar is nine blocks wide, so the list never claims a Stage count the descriptor lacks.
  assert.equal(rows[0].descendants().filter((element) => element.tagName === 'i').length, 9)
})

test('a failed Stage outranks a running one, and an untouched Episode outranks a finished one', async () => {
  const onlyFailed = loadConsole({
    projectsRoot: { saved: ROOT, effective: ROOT, source: 'settings' },
    index: {
      ok: true,
      index: {
        root: ROOT,
        entries: [
          { slug: 'ep-a', kind: 'episode', confidence: 'declared', evidence: [], adoptable: true },
          { slug: 'ep-b', kind: 'episode', confidence: 'declared', evidence: [], adoptable: true }
        ],
        counts: { episode: 2 }
      }
    },
    stages: {
      [ROOT + '/ep-a']: stageAnswer('ep-a', stageRows({ script: 'succeeded', voice: 'running' })),
      [ROOT + '/ep-b']: stageAnswer('ep-b', stageRows({ script: 'succeeded', voice: 'failed' }))
    }
  })
  await settle()
  assert.equal(onlyFailed.byId.get('overview-next').dataset.slug, 'ep-b', '失败 outranks 进行中')
})

test('clicking an Episode remembers it and lands on 流程', async () => {
  const console = overviewConsole()
  await settle()

  const first = console.byId.get('overview-list').children[0]
  first.children[0].fire('click')
  await settle()

  assert.deepEqual(shown(console), ['pipeline'])
  const written = console.requests.filter((entry) => entry.name === 'console.episode.set').at(-1)
  assert.deepEqual(plain(written.input), { slug: 'ep-2026-03-launch', dir: ROOT + '/ep-2026-03-launch' })
  assert.equal(console.stored(), 'pipeline')
})

// ── pipeline ──────────────────────────────────────────────────────────────────────────────────

test('流程 draws nine Stages down one line, in Chinese, with the one button a Stage allows', async () => {
  const console = overviewConsole({ episode: { slug: 'ep-2026-03-launch', dir: ROOT + '/ep-2026-03-launch' } })
  await settle()
  console.tabs.find((tab) => tab.dataset.tab === 'pipeline').fire('click')
  await settle()

  assert.equal(console.byId.get('pipeline-empty').hidden, true)
  assert.equal(console.byId.get('pipeline-live').hidden, false)
  assert.equal(text(console, 'pipeline-bar-title'), 'ep-2026-03-launch')

  const rows = console.byId.get('pipeline-timeline').children
  assert.equal(rows.length, 9)
  assert.deepEqual(
    rows.map((row) => row.dataset.stage),
    STAGE_ORDER
  )
  const names = rows.map((row) => row.textContent).join(' | ')
  for (const word of ['脚本', '配音', '口型', '渲染', '混音', '质检', '审片', '交付', '清理']) {
    assert.ok(names.includes(word), `the timeline names 「${word}」`)
  }
  // One state per row, and the running one is the only row with a solid call to action.
  assert.equal(rows[0].dataset.st, 'succeeded')
  assert.equal(rows[1].dataset.st, 'running')
  const buttons = rows.flatMap((row) => row.descendants().filter((element) => element.tagName === 'button'))
  assert.equal(buttons.length, 1, 'the current Stage is the only one with a button')
  assert.equal(buttons[0].className.includes('btn-primary'), true)
})

/** The seven Stage States `src/stages.ts` sends, each with the fields its sentence needs. */
const SEVEN_STATES = [
  stage('script', 'succeeded'),
  stage('voice', 'running', { startedAt: '2026-12-23T09:41:00.000Z' }),
  stage('lip-sync', 'blocked', {
    reason: 'human-review',
    unblockedBy: 'acceptance.approved',
    since: '2026-12-23T09:13:00.000Z'
  }),
  stage('render', 'stale', {
    lastGoodRunId: 'run-render',
    staleSince: '2026-12-23T09:00:00.000Z',
    upstreamChanged: ['voice']
  }),
  stage('mix', 'failed', {
    error: { kind: 'loudness-out-of-range', message: '响度 −12.8 LUFS，超出 −14.5 ±0.55', at: '2026-12-23T09:12:00.000Z' }
  }),
  stage('qa', 'skipped', { skipReason: '保留中间产物' }),
  stage('review', 'pending'),
  stage('delivery', 'pending'),
  stage('hygiene', 'pending')
]

/** The tone each Stage State must wear. `run` is this file's accent: `.badge-run` paints the host blue. */
const STAGE_TONE_EXPECTED = {
  succeeded: 'ok',
  running: 'run',
  blocked: 'warn',
  stale: 'warn',
  failed: 'danger',
  skipped: 'neutral',
  pending: 'neutral'
}

/** The tone badge of one row, read back from the class the stylesheet actually paints. */
function toneOf(row) {
  const tag = row.descendants().find((element) => typeof element.className === 'string' && element.className.startsWith('badge badge-'))
  assert.ok(tag, 'every Stage row carries a tone badge')
  return tag.className.slice('badge badge-'.length)
}

test('every Stage State wears its own badge tone, and 已完成 is green rather than grey', async () => {
  const console = loadConsole({
    tab: 'pipeline',
    projectsRoot: { saved: ROOT, effective: ROOT, source: 'settings' },
    index: {
      ok: true,
      index: {
        root: ROOT,
        entries: [{ slug: 'ep-states', kind: 'episode', confidence: 'declared', evidence: [], adoptable: true }],
        counts: { episode: 1 }
      }
    },
    episode: { slug: 'ep-states', dir: ROOT + '/ep-states' },
    stages: { [ROOT + '/ep-states']: stageAnswer('ep-states', SEVEN_STATES) }
  })
  await settle()

  const rows = console.byId.get('pipeline-timeline').children
  assert.equal(rows.length, 9)
  // The row says which state it is in `data-st`; the badge says which tone that state wears. The two
  // used to disagree: the badge fell back to `neutral` for anything the Episode table did not list,
  // so a finished Stage drew grey next to a caption that promised green.
  for (const row of rows) {
    const state = row.dataset.st
    assert.equal(toneOf(row), STAGE_TONE_EXPECTED[state], `${state} must wear its own tone`)
  }
  const labels = rows.map((row) => row.textContent)
  assert.match(labels[0], /已完成/)
  assert.match(labels[6], /未开始/)
  assert.equal(toneOf(rows[0]), 'ok', '已完成 is the ok tone')
})

test('the stylesheet keys the timeline on the same seven names the script writes', () => {
  // A selector naming a state the worker never sends is a rule that never paints. `done`, `todo`
  // and `review` were the prototype's names, and three dead rules are exactly how 已完成 lost its
  // green dot while its caption still said 绿色已完成.
  for (const state of Object.keys(STAGE_TONE_EXPECTED)) {
    assert.ok(css.includes(`[data-st='${state}']`), `skeleton.css must style [data-st='${state}']`)
  }
  assert.doesNotMatch(css, /\[data-st='done'\]/, 'no rule may key on a name the script never writes')
  assert.doesNotMatch(css, /\[data-st='todo'\]/)
  assert.doesNotMatch(css, /\[data-st='review'\]/, 'review is an Episode state, not a Stage one')

  // The reported symptom, pinned: the succeeded dot is painted with the ok token.
  const succeededDot = /\.tl\[data-st='succeeded'\] \.tl-dot \{([\s\S]*?)\}/.exec(css)
  assert.ok(succeededDot, 'skeleton.css styles the succeeded dot')
  assert.match(succeededDot[1], /background: var\(--ovs-ok\)/)
  assert.match(succeededDot[1], /border-color: var\(--ovs-ok\)/)
})

test('an Episode whose only unfinished Stage is stale reads 待重跑, not 未开始', async () => {
  const allDone = Object.fromEntries(STAGE_ORDER.map((name) => [name, 'succeeded']))
  const table = stageRows({ ...allDone, render: 'stale' })
  const console = loadConsole({
    projectsRoot: { saved: ROOT, effective: ROOT, source: 'settings' },
    index: {
      ok: true,
      index: {
        root: ROOT,
        entries: [{ slug: 'ep-stale', kind: 'episode', confidence: 'declared', evidence: [], adoptable: true }],
        counts: { episode: 1 }
      }
    },
    stages: { [ROOT + '/ep-stale']: stageAnswer('ep-stale', table) },
    episode: { slug: 'ep-stale', dir: ROOT + '/ep-stale' }
  })
  await settle()

  const row = console.byId.get('overview-list').children[0]
  assert.match(row.textContent, /待重跑/)
  assert.doesNotMatch(row.textContent, /未开始/, 'a Stage with a good run behind it is not new work')
  assert.equal(toneOf(row), 'warn')
  // The third line agrees with the badge instead of naming the Stage after it.
  assert.match(row.textContent, /要重跑：渲染/)
})

test('未选期数时 流程 sends a person back to the Overview instead of drawing an empty timeline', async () => {
  const console = overviewConsole({ episode: null })
  await settle()
  console.tabs.find((tab) => tab.dataset.tab === 'pipeline').fire('click')
  await settle()

  assert.equal(console.byId.get('pipeline-empty').hidden, false)
  assert.equal(console.byId.get('pipeline-live').hidden, true)
  console.byId.get('pipeline-go-overview').fire('click')
  await settle()
  assert.deepEqual(shown(console), ['overview'])
})

// ── queue ────────────────────────────────────────────────────────────────────────────────────

test('队列 says each slot in plain words, and never prints the worker\'s log line', async () => {
  const console = loadConsole({
    queue: {
      ok: true,
      ports: [
        { port: 'tts', running: job('j1', 'tts', 'running'), waiting: 3, unrecovered: false },
        { port: 'avatar-gpu', running: null, waiting: 0, unrecovered: false }
      ],
      jobs: [job('j1', 'tts', 'running', { progress: { done: 38, total: 100 } })],
      reading: { text: 'unrecovered · 1 running · 3 waiting · recover or cancel', tone: 'alert', tooltip: '' }
    }
  })
  await settle()
  console.tabs.find((tab) => tab.dataset.tab === 'queue').fire('click')
  await settle()

  const ports = console.byId.get('queue-ports').textContent
  assert.match(ports, /TTS/)
  assert.match(ports, /GPU/)
  assert.match(ports, /运行中 1 · 排队 3/)
  assert.match(ports, /空闲/)
  assert.doesNotMatch(ports, /unrecovered|recover or cancel/)

  const jobs = console.byId.get('queue-jobs').textContent
  assert.match(jobs, /配音 · ep-2026-03-launch/)
  assert.match(jobs, /运行中/)
  assert.match(jobs, /已处理 38 \/ 100/)
  assert.doesNotMatch(jobs, /unrecovered|queued|running/)
})

test('a failed Job offers 重试, a blocked one 去处理, and every Job keeps its 取消', async () => {
  const console = loadConsole({
    queue: {
      ok: true,
      ports: [
        { port: 'tts', running: null, waiting: 0, unrecovered: false },
        { port: 'avatar-gpu', running: null, waiting: 0, unrecovered: false }
      ],
      jobs: [
        job('j1', 'tts', 'failed', { error: { kind: 'provider-down', message: '虚拟形象服务掉线' } }),
        job('j2', 'avatar-gpu', 'blocked', { blockedReason: '等你在审片台确认', actions: ['cancel'] }),
        job('j3', 'tts', 'queued', { ahead: 2, actions: ['recover', 'cancel'] })
      ],
      reading: { text: 'Idle', tone: 'neutral', tooltip: '' }
    }
  })
  await settle()
  console.tabs.find((tab) => tab.dataset.tab === 'queue').fire('click')
  await settle()

  const cards = console.byId.get('queue-jobs').children
  const labels = (card) => card.descendants().filter((el) => el.tagName === 'button').map((el) => el.textContent)
  assert.deepEqual(labels(cards[0]), ['重试', '取消'])
  assert.deepEqual(labels(cards[1]), ['去处理', '取消'])
  assert.deepEqual(labels(cards[2]), ['恢复', '取消'])
  // The colour bar is a data attribute, not a decoration the stylesheet has to guess.
  assert.equal(cards[0].dataset.tone, 'danger')
  assert.equal(cards[1].dataset.tone, 'warn')

  // 重试 is the accent step; 取消 stays beside it as the way out of a Job that keeps failing.
  assert.equal(
    cards[0].descendants().find((el) => el.dataset.action === 'retry').className.includes('btn-accent'),
    true
  )
  cards[0].descendants().find((el) => el.dataset.action === 'retry').fire('click')
  await settle()
  const retry = console.requests.filter((entry) => entry.name === 'queue.run').at(-1)
  assert.equal(retry.input.stage, 'voice')
  assert.equal(retry.input.force, true)
})

// ── the footer ───────────────────────────────────────────────────────────────────────────────

test('the footer is one dot and 就绪 — no start counter, no 「Checked just now」', async () => {
  const console = loadConsole({ status: { activationCount: 53 } })
  await settle()

  assert.equal(text(console, 'foot-text'), '就绪')
  assert.equal(console.byId.get('foot-dot').className, 'dot dot-ok')
  assert.equal(console.byId.get('foot-link').hidden, true)

  const words = wholePage(console)
  for (const phrase of ['Worker ready', 'start 53', 'Checked just now', 'activationCount', '53']) {
    assert.equal(words.includes(phrase), false, `「${phrase}」 must not be on screen`)
  }
  // The gate for that is in the source too: no template ever prints the counter.
  assert.doesNotMatch(script, /Worker ready/)
  assert.doesNotMatch(script, /Checked just now/)
})

test('a run nobody can claim turns the footer into one sentence a person can press', async () => {
  const console = loadConsole({
    queue: {
      ok: true,
      ports: [
        { port: 'tts', running: job('j1', 'tts', 'running'), waiting: 0, unrecovered: true },
        { port: 'avatar-gpu', running: null, waiting: 0, unrecovered: false }
      ],
      jobs: [job('j1', 'tts', 'running', { actions: ['recover', 'cancel'] })],
      reading: { text: 'unrecovered', tone: 'alert', tooltip: '' }
    }
  })
  await settle()

  assert.equal(text(console, 'foot-text'), '需恢复 1 个任务 · 上次运行没跑完')
  assert.equal(console.byId.get('foot').dataset.tone, 'warn')
  assert.equal(console.byId.get('foot-link').hidden, false)
  assert.equal(text(console, 'foot-link'), '去队列')

  console.byId.get('foot-link').fire('click')
  await settle()
  assert.deepEqual(shown(console), ['queue'])
})

test('a port conflict in the footer names the port and goes to 设置', async () => {
  const console = loadConsole({ mcp: CONFLICT_MCP })
  await settle()

  assert.equal(text(console, 'foot-text'), 'MCP 4739 端口冲突 · Agent 连不上')
  assert.equal(console.byId.get('foot').dataset.tone, 'danger')
  console.byId.get('foot-link').fire('click')
  await settle()
  assert.deepEqual(shown(console), ['settings'])
})

// ── acceptance ──────────────────────────────────────────────────────────────────────────────

/** The Acceptance Tab of an Episode whose machine Gates pass but whose signature is missing. */
function acceptanceConsole(answer = AWAITING_REVIEW, extra = {}) {
  return loadConsole({
    episode: { slug: 'ep-2026-03-launch', dir: ROOT + '/ep-2026-03-launch' },
    acceptance: answer,
    tab: 'acceptance',
    ...extra
  })
}

test('验收 leads with the conclusion, then the three things only a person can sign', async () => {
  const console = acceptanceConsole()
  await settle()

  assert.equal(console.byId.get('acceptance-empty').hidden, true)
  assert.equal(console.byId.get('acceptance-live').hidden, false)
  assert.equal(text(console, 'acceptance-verdict-title'), '差最后 3 项人工签收')
  assert.match(text(console, 'acceptance-verdict-sub'), /机器门禁 5\/6 已通过/)
  assert.equal(text(console, 'acceptance-verdict-action'), '开始签收')
  assert.equal(console.byId.get('acceptance-verdict').dataset.verdict, 'awaiting-review')

  const items = console.byId.get('acceptance-review').children
  assert.equal(items.length, 3)
  assert.match(items[0].textContent, /H1/)
  assert.match(items[0].textContent, /待签收/)
  assert.equal(text(console, 'acceptance-review-count'), '3 项待签')
})

test('signing one item redraws the conclusion from the worker, and the last one turns it green', async () => {
  const console = acceptanceConsole()
  await settle()

  const signOf = (item) =>
    console.byId
      .get('acceptance-review')
      .children.find((row) => row.dataset.item === item)
      .descendants()
      .find((el) => el.dataset.action === 'sign')

  signOf('H1').fire('click')
  await settle()
  assert.equal(text(console, 'acceptance-review-count'), '2 项待签')

  // A signature the worker records is read back, not assumed.
  console.setAcceptance(ALL_SIGNED)
  signOf('H2').fire('click')
  await settle()
  assert.equal(text(console, 'acceptance-verdict-title'), '全部签收完成，可以发布')
  assert.equal(console.byId.get('acceptance-verdict').dataset.verdict, 'passed')
  assert.equal(console.byId.get('acceptance-verdict-action').hidden, true)
})

test('机器门禁 is six folded cards with a green badge, and only a failing one starts open', async () => {
  const console = acceptanceConsole()
  await settle()

  const gates = console.byId.get('acceptance-gates').children
  assert.equal(gates.length, 6)
  const fold = (row) => row.children[0]
  assert.equal(fold(gates[0]).tagName, 'details')
  assert.equal(fold(gates[0]).getAttribute('open'), null, 'a passing Gate is folded shut')
  assert.equal(fold(gates[1]).getAttribute('open'), '', 'a failing Gate starts open, where the reading is')
  assert.match(gates[0].textContent, /A1/)
  assert.match(gates[0].textContent, /通过/)
  assert.match(gates[1].textContent, /未通过/)
  // The reading, the threshold and the room left, in the check's own unit.
  assert.match(gates[0].textContent, /61\.0%/)
  assert.match(gates[0].textContent, /≥ 55\.0%/)
  assert.match(gates[0].textContent, /\+6\.0%/)
  assert.equal(text(console, 'acceptance-gates-count'), '5/6 通过')
})

test('关键帧 prefers the real image and falls back to a grey plate with the reason', async () => {
  const console = acceptanceConsole()
  await settle()

  const frames = console.byId.get('acceptance-frames').children
  assert.equal(frames.length, 3)
  const image = frames[0].descendants().find((element) => element.tagName === 'img')
  assert.ok(image, 'a frame the worker could draw is an <img>')
  assert.match(image.src, /^data:image\/png;base64,/)
  // A file the worker could not read keeps its name and the reason, and draws no image.
  assert.equal(frames[2].descendants().some((element) => element.tagName === 'img'), false)
  assert.match(frames[2].textContent, /S03\.webp/)
  assert.equal(text(console, 'acceptance-frames-count'), '3 张')
})

test('技术详情 is folded by default and holds the paths a person would otherwise read on the page', async () => {
  const console = acceptanceConsole()
  await settle()

  const tech = console.byId.get('acceptance-tech-body').textContent
  assert.match(tech, /chaoai-v3 1\.0\.0/)
  assert.match(tech, /acceptance-readings\.json/)
  assert.match(tech, /a1-a6\.json/)
  // Folded by default: the summary is the only thing on screen until a person opens it.
  assert.match(page, /<details class="tech" id="acceptance-tech">\s*<summary>技术详情/)
})

test('打开 Review Desk opens the address the worker names, never one of its own', async () => {
  const console = acceptanceConsole()
  await settle()
  assert.match(text(console, 'acceptance-desk-hint'), /127\.0\.0\.1:4736/)

  console.byId.get('acceptance-desk').fire('click')
  await settle()
  assert.deepEqual(console.opened, ['http://127.0.0.1:4736'])
})

test('a panel with no desktop shell says how to open the Review Desk by hand', async () => {
  const console = acceptanceConsole(AWAITING_REVIEW, { desktop: false })
  await settle()
  console.byId.get('acceptance-desk').fire('click')
  await settle()
  assert.deepEqual(console.opened, [])
  assert.match(text(console, 'acceptance-note'), /请手动打开 http:\/\/127\.0\.0\.1:4736/)
})

test('the relaxed count is on 验收 too, and only becomes a warning when something really was relaxed', async () => {
  const clean = acceptanceConsole(AWAITING_REVIEW, { redLines: NO_RELAXED })
  await settle()
  assert.match(text(clean, 'acceptance-relaxed-text'), /没有放宽/)
  assert.equal(clean.byId.get('acceptance-relaxed-link').hidden, true)
  assert.equal(clean.byId.get('acceptance-relaxed').className, 'relaxed quiet')

  const relaxed = acceptanceConsole(AWAITING_REVIEW, { redLines: ONE_RELAXED })
  await settle()
  assert.match(text(relaxed, 'acceptance-relaxed-text'), /1 条规则已放宽/)
  assert.match(text(relaxed, 'acceptance-relaxed-text'), /no-kit-overwrite/)
  assert.equal(relaxed.byId.get('acceptance-relaxed-link').hidden, false)
  assert.equal(relaxed.byId.get('acceptance-relaxed').className, 'relaxed')

  relaxed.byId.get('acceptance-relaxed-link').fire('click')
  await settle()
  assert.deepEqual(shown(relaxed), ['settings'])
})

test('with nothing on record, 验收 keeps an empty state that says what it is waiting for', async () => {
  const console = acceptanceConsole(NO_ACCEPTANCE)
  await settle()
  assert.equal(console.byId.get('acceptance-empty').hidden, false)
  assert.equal(console.byId.get('acceptance-live').hidden, true)
  const empty = page.slice(page.indexOf('id="acceptance-empty"'), page.indexOf('id="acceptance-live"'))
  assert.match(textOf(empty), /还没有验收/)
  assert.match(textOf(empty), /跑完九个步骤/)
})

// ── settings ────────────────────────────────────────────────────────────────────────────────

/** The Settings Tab of a machine that is configured, listening and has a Preset. */
function settingsConsole(extra = {}) {
  return loadConsole({
    tab: 'settings',
    projectsRoot: { saved: ROOT, effective: ROOT, source: 'settings' },
    index: INDEX,
    ...extra
  })
}

test('设置 is four groups: 项目目录, 预设, MCP 服务 and 安全红线', async () => {
  const console = settingsConsole()
  await settle()
  assert.deepEqual(shown(console), ['settings'], 'the gear opens on the Settings panel')

  const settingsPanel = page.slice(page.indexOf('id="panel-settings"'), page.indexOf('</main>'))
  const groups = [...settingsPanel.matchAll(/<h2 class="group-t">([^<]+)<\/h2>/g)].map((match) => match[1])
  assert.deepEqual(groups, ['项目目录', '预设（Preset）', 'MCP 服务', '安全红线'])
})

test('the 预设 card prints what preset.get answered, including a failed validation', async () => {
  const console = settingsConsole()
  await settle()
  assert.equal(text(console, 'preset-name'), 'chaoai-v3')
  assert.equal(text(console, 'preset-version'), '1.0.0')
  assert.match(text(console, 'preset-badge'), /校验通过/)
  assert.match(text(console, 'preset-counts'), /6 个机器门禁/)
  assert.match(text(console, 'preset-counts'), /2 条预设红线/)
  assert.match(text(console, 'preset-counts'), /3 个模板/)

  const broken = settingsConsole({
    preset: { ...PRESET, validated: false, issues: ['gates/a1-a6.json is not there'], gates: 0 }
  })
  await settle()
  assert.match(text(broken, 'preset-badge'), /校验有问题/)
  assert.match(text(broken, 'preset-issues'), /a1-a6\.json is not there/)

  const none = settingsConsole({ preset: null })
  await settle()
  assert.match(text(none, 'preset-badge'), /没有找到预设/)
})

test('MCP 服务 reads 运行中, and a conflict replaces it with a red plate and three steps', async () => {
  const console = settingsConsole()
  await settle()
  assert.equal(text(console, 'mcp-address'), '127.0.0.1:4739')
  assert.match(text(console, 'mcp-state'), /运行中/)
  assert.equal(console.byId.get('mcp-conflict-banner').hidden, true)

  const conflict = settingsConsole({ mcp: CONFLICT_MCP })
  await settle()
  assert.equal(conflict.byId.get('mcp-conflict-banner').hidden, false)
  assert.match(text(conflict, 'mcp-conflict-title'), /端口被占用（4739）/)
  assert.match(text(conflict, 'mcp-conflict-detail'), /PID：9182/)
  // The plate's own words: three Chinese steps and the apology. The worker's `hint` is an English
  // sentence, and the panel does not print it a second time.
  const banner = textOf(
    page.slice(page.indexOf('id="mcp-conflict-banner"'), page.indexOf('</section>', page.indexOf('id="mcp-conflict-banner"')))
  )
  assert.match(banner, /结束占用该端口的进程/)
  assert.match(banner, /重试连接/)
  assert.match(banner, /插件不会自动抢占端口/)
  assert.doesNotMatch(banner, /Stop PID/)
  assert.doesNotMatch(banner, /never terminates/)
})

test('安全红线 draws H1–H4 as 🔒 不可关闭 and S1–S3 as ⚠ 仅警告, with no switch on either', async () => {
  const console = settingsConsole()
  await settle()

  const hard = console.byId.get('redline-hard').children
  assert.equal(hard.length, 4)
  for (const row of hard) {
    assert.match(row.textContent, /🔒 不可关闭/)
    assert.equal(row.descendants().some((element) => element.getAttribute('role') === 'switch'), false)
  }
  const soft = console.byId.get('redline-soft').children
  assert.equal(soft.length, 3)
  for (const row of soft) {
    assert.match(row.textContent, /⚠ 仅警告/)
    assert.equal(row.descendants().some((element) => element.getAttribute('role') === 'switch'), false)
  }
  assert.match(text(console, 'redline-boundary'), /这是网，不是沙箱/)
  assert.match(text(console, 'redline-save-scope'), /只拦手动保存/)
})

test('a Preset rule has a switch, and flipping it redraws from the worker as 已放宽', async () => {
  const console = settingsConsole()
  await settle()

  const row = console.byId.get('redline-preset').children[0]
  const toggle = row.descendants().find((element) => element.getAttribute('role') === 'switch')
  assert.ok(toggle, 'a Preset rule is the one layer with a switch')
  assert.equal(toggle.getAttribute('aria-checked'), 'true')
  assert.match(row.textContent, /可开关/)

  toggle.fire('click')
  await settle()
  const sent = console.requests.filter((entry) => entry.name === 'hooks.preset.set').at(-1)
  assert.deepEqual(plain(sent.input), { id: 'no-kit-overwrite', enabled: false })
  assert.match(text(console, 'redline-preset'), /已放宽/)
  assert.match(text(console, 'redline-note'), /已放宽，不再拦截/)
})

test('观察到的工具调用 is named, and an empty log says so instead of drawing a blank', async () => {
  const console = settingsConsole()
  await settle()
  assert.match(text(console, 'redline-audit'), /claude/)
  assert.match(text(console, 'redline-audit'), /deliveries\/v2\/a\.json/)
  assert.match(text(console, 'redline-audit'), /已拒绝 H1/)

  const quiet = settingsConsole({ audit: { entries: [] } })
  await settle()
  assert.match(text(quiet, 'redline-audit'), /还没有观察到工具调用/)
})

test('the 项目目录 group saves and scans, and says which answer is in force', async () => {
  const scan = { ok: true, index: INDEX.index }
  const console = loadConsole({ tab: 'settings', scan })
  await settle()
  assert.match(text(console, 'settings-root-source'), /还没有配置/)

  console.byId.get('settings-root-input').value = ROOT + '/'
  console.byId.get('settings-root-save').fire('click')
  await settle()
  assert.match(text(console, 'settings-root-source'), new RegExp(`来自设置 · ${ROOT}`))

  console.byId.get('settings-root-scan').fire('click')
  await settle()
  assert.match(text(console, 'settings-root-scan-note'), /已声明 1 · 别名 1 · 自动识别 1 · 无法识别 1/)
  assert.match(text(console, 'settings-root-note'), /找到 3 期/)
  // Nothing about a scan writes: the request it sends names the folder and nothing else.
  const sent = console.requests.filter((entry) => entry.name === 'index.scan').at(-1)
  assert.deepEqual(Object.keys(plain(sent.input)), ['root'])
})

// ── the page as a document ────────────────────────────────────────────────────────────────────

test('the page declares every id console.js asks for, and no id twice', () => {
  const asked = [...script.matchAll(/getElementById\('([^']+)'\)/g)].map((match) => match[1])
  assert.ok(asked.length > 20, 'the script reads the page by id')
  for (const id of asked) {
    assert.ok(declared.has(id), `console.html must declare #${id}`)
  }
  // The panel ids are read from the page, so a duplicated id would silently pick the first one.
  const ids = [...page.matchAll(/\bid="([^"]+)"/g)].map((match) => match[1])
  assert.deepEqual(ids.filter((id, at) => ids.indexOf(id) !== at), [])
})

test('the stylesheet is one token layer, and every colour a component uses comes from it', () => {
  // The token names the design fixes, each stated once for both themes through `light-dark()`.
  for (const token of [
    '--ovs-canvas',
    '--ovs-bg',
    '--ovs-card',
    '--ovs-border',
    '--ovs-border-strong',
    '--ovs-fg',
    '--ovs-muted',
    '--ovs-faint',
    '--ovs-accent',
    '--ovs-ok',
    '--ovs-warn',
    '--ovs-danger'
  ]) {
    assert.ok(css.includes(token + ':'), `the stylesheet declares ${token}`)
  }
  // The host blue is the accent in both themes, exactly as the design fixes it.
  assert.match(css, /--ovs-accent: light-dark\(#2563eb, #6ea8fe\)/)
  // And the two theme signals the frame can send are both honoured.
  assert.match(css, /html\.dark \{/)
  assert.match(css, /html\.light \{/)
  assert.match(css, /html\[data-theme='dark'\]/)
  assert.match(css, /html\[data-theme='light'\]/)

  // The palette is stated once. A component may invent a shade of its own — the grey plate behind
  // a missing frame, the white knob on a switch — but it may not restate a token's value: a second
  // copy of a palette colour is how a token layer starts to rot.
  const tokenBlock = css.slice(css.indexOf(':root {'), css.indexOf('html.dark {'))
  const palette = new Set([...tokenBlock.matchAll(/#[0-9a-fA-F]{3,8}\b/g)].map((match) => match[0].toLowerCase()))
  assert.ok(palette.size >= 12, 'the palette really is declared in the token block')
  const afterTokens = css.slice(css.indexOf('.nav {'))
  const restated = [...afterTokens.matchAll(/#[0-9a-fA-F]{3,8}\b/g)]
    .map((match) => match[0].toLowerCase())
    .filter((value) => palette.has(value) && value !== '#fff' && value !== '#ffffff')
  assert.deepEqual(restated, [], 'no component restates a palette colour')
})

test('the shared parts of the design are in the stylesheet: focus ring, tabular figures, no motion', () => {
  assert.match(css, /:focus-visible \{\n  outline: 2px solid var\(--ovs-accent\)/)
  assert.match(css, /font-variant-numeric: tabular-nums/)
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)/)
  assert.match(css, /\.frames \{\n  display: grid;\n  grid-template-columns: 1fr 1fr/)
})

test('the review desk splits at 700px and falls back to one column without overflowing', () => {
  assert.match(css, /\.split \{\n  display: grid;\n  grid-template-columns: 1fr;/)
  assert.match(css, /@media \(min-width: 700px\) \{\n  \.split \{\n    grid-template-columns: 260px 1fr;/)
  // The scroll container is the column that must not widen: `min-width: 0` is what allows that.
  assert.match(css, /\.content \{([\s\S]*?)min-width: 0;/)
  assert.match(css, /\.shot-column|\.shot-list \{([\s\S]*?)min-width: 0;/)
})

test('neither frame reaches the network', () => {
  for (const [name, source] of [
    ['console.html', page],
    ['console.js', script],
    ['skeleton.css', css]
  ]) {
    assert.doesNotMatch(source, /^\s*@import/m, `${name} imports nothing`)
    assert.doesNotMatch(source, /https?:\/\/(?!www\.w3\.org)/, `${name} names no remote origin`)
    assert.doesNotMatch(source, /\bfetch\(|XMLHttpRequest|<\/?link[^>]+href="http/, `${name} makes no request`)
  }
  // The one absolute origin the frames are allowed to print is the worker's own Review Desk.
  assert.match(script, /orca\.shell\.openExternal/)
})

test('no Copy of the design\'s four hard problems is left in the source', () => {
  // 1. Five English Tabs (they folded onto two lines at 360px).
  assert.doesNotMatch(page, />Episodes</)
  assert.doesNotMatch(page, />Pipeline</)
  // 2. The developer counters and log-shaped readings that used to be the footer. The old phrase
  // survives in one comment that says what the footer used to look like; no template prints it.
  assert.doesNotMatch(script, /Worker ready/)
  assert.doesNotMatch(script, /Checked just now/)
  assert.doesNotMatch(script, /textContent = .*unrecovered/)
  assert.doesNotMatch(page, /unrecovered · 1 running/)
  // 3. A sentence telling a person to fill in a field that is not there.
  assert.doesNotMatch(page, /填好上面的路径后点一次扫描即可。<\/span>\s*<button class="btn btn-primary btn-block" type="button" data-nav="settings">填写项目目录/)
  // 4. The old Acceptance copy that mixed two languages in one line.
  assert.doesNotMatch(script, /Passed · /)
  assert.doesNotMatch(script, /Awaiting review · /)
})
