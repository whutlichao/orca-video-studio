// Safety red-line hook engine (Spec §4.7.1, §4.7.2; ADR-0009).
// Red lines are layered so irreversible losses fail closed (hard rules H1–H4, compiled in and never
// closable), engineering-habit traps only warn (soft rules S1–S3), and Preset rules are data-driven,
// closable, and fail open so a broken Preset regex can never lock a user out of their terminal.
// The judgement path performs zero I/O and zero network calls: every workspace root and branch
// reading arrives through the in-memory cache populated outside the hooks.
import { resolve } from 'node:path'
import type { JsonValue } from 'orca'

/** Spec §4.7.2 rule 1: the plugin's own budget inside the host's 2 s. */
export const HOOK_BUDGET_MS = 300

/** Spec §4.7.2's 边界声明. Must contain the words 「这是网，不是沙箱」. */
export const BOUNDARY_NOTICE: string =
  '这是网，不是沙箱：命令经变量间接构造、或在插件看不到的终端（SSH 远端、非 Orca 终端）里执行时拦不住，所以它只是网，不是强隔离。'

/**
 * Spec §4.7.2 rule 3, said in the words the Settings Tab prints: `editor.save.before` sees an
 * explicit save (⌘/Ctrl+S, or the editor's own Save), never an autosave. That is why this red line
 * cannot live on the save hook alone and also runs on `terminal.send` and `agent.tool.before`.
 */
export const SAVE_SCOPE_NOTE: string =
  '这个 hook 只拦手动保存，不拦自动保存；因此红线不挂在这一处，终端与工具入参上各有一道。'

export type RedLineLayer = 'hard' | 'soft' | 'preset'

export type RedLine = {
  id: string
  layer: RedLineLayer
  /** Short name for the Settings Tab, e.g. 'Delivery 不可变'. */
  title: string
  /** The match, described in words for the Settings Tab, e.g. 'deliveries/vN + rm/mv/cp/重定向…'. */
  match: string
  /** The deny or warn sentence this rule answers with. */
  message: string
  /** Hard and soft rules are never closable; a Preset rule is. */
  closable: boolean
  enabled: boolean
  /** True once a closable rule has been turned off: the console badges it 「已放宽」. */
  relaxed: boolean
}

export type PresetRedLine = { id: string; match: string; message: string; enabled?: boolean }

export type Verdict =
  | { kind: 'pass' }
  | { kind: 'deny'; rule: string; reason: string }
  | { kind: 'warn'; rule: string; reason: string }

/** What the judgement path may read. Everything here is in memory: no I/O, no network. */
export type RedLineContext = {
  /** Absolute path of the workspace the hook is judging for, or null when Orca named none. */
  workspaceRoot: string | null
  /** The branch that workspace is on, from the cached `workspace.created` / refresh reading. */
  currentBranch: string | null
  /** Branches the refresh found an upstream for: what H4 compares against. */
  upstreamBranches: readonly string[]
  /** The Preset's rules, already conflict-checked and with `enabled` resolved. */
  presetRules: readonly PresetRedLine[]
}

const H2_REASON =
  '拒绝跨 workspace 写入：目标在当前 workspace 之外（保护正在出片的其它 worktree）。'
const H3_REASON = '拒绝删除根目录或用户主目录。'
const H4_REASON = '分支已有上游，拒绝强推或 reset --hard；要回退请开新分支。'
const S1_REASON =
  '按名字杀进程会连带收掉正在使用的 run.sh 子进程，finally 会立刻释放刚拿到的 L4。请用 kill <pid> 或 colab release-gpus。'
const S2_REASON =
  '宣告释放前先核 Active assignments: 0 与 0.00/hr；否则孤儿仍按 2.73/hr 计费。'
const S3_REASON =
  'setsid/nohup 起的驱动会在 run 结束后 5–6 分钟被回收；请改用 launchd 档或 manual 档。'

function h1Reason(version: number): string {
  return `交付分区不可变：v${version} 一经产出不再修改。要出新版本，请改用 video.delivery.publish 生成 v${version + 1}。`
}

/** [H1..H4], the rules compiled into the plugin (Spec §4.7.1, ADR-0009). */
export const HARD_RULES: readonly RedLine[] = Object.freeze([
  Object.freeze({
    id: 'H1',
    layer: 'hard',
    title: 'Delivery 不可变',
    match: 'deliveries/vN + rm/mv/cp/重定向/tee/truncate/sed -i/git checkout --/git clean',
    message:
      '交付分区不可变：vN 一经产出不再修改。要出新版本，请改用 video.delivery.publish 生成 vN+1。',
    closable: false,
    enabled: true,
    relaxed: false
  }),
  Object.freeze({
    id: 'H2',
    layer: 'hard',
    title: '跨 workspace 写入',
    match: '写/删目标落在当前 workspace 根之外',
    message: H2_REASON,
    closable: false,
    enabled: true,
    relaxed: false
  }),
  Object.freeze({
    id: 'H3',
    layer: 'hard',
    title: '根目录删除',
    match: 'rm -r(f) /、/*、/.*、~、~/*、$HOME、${HOME} 或 --no-preserve-root',
    message: H3_REASON,
    closable: false,
    enabled: true,
    relaxed: false
  }),
  Object.freeze({
    id: 'H4',
    layer: 'hard',
    title: '历史改写',
    match: '对已有上游的分支执行 git push --force/-f/--force-with-lease/--force-if-includes 或 git reset --hard',
    message: H4_REASON,
    closable: false,
    enabled: true,
    relaxed: false
  })
])

/** [S1..S3], the rules that warn and never refuse (Spec §4.7.1, ADR-0009). */
export const SOFT_RULES: readonly RedLine[] = Object.freeze([
  Object.freeze({
    id: 'S1',
    layer: 'soft',
    title: '按名字杀进程',
    match: 'pkill / killall',
    message: S1_REASON,
    closable: false,
    enabled: true,
    relaxed: false
  }),
  Object.freeze({
    id: 'S2',
    layer: 'soft',
    title: '未核读数宣告释放',
    match: 'release / 已释放 / freed 且未同时含 Active assignments: 0 与 0.00/hr',
    message: S2_REASON,
    closable: false,
    enabled: true,
    relaxed: false
  }),
  Object.freeze({
    id: 'S3',
    layer: 'soft',
    title: '易被回收的长驱动',
    match: 'setsid / nohup',
    message: S3_REASON,
    closable: false,
    enabled: true,
    relaxed: false
  })
])

/** ['H1','H2','H3','H4']: an id a Preset rule may not take, in any case. */
export const RESERVED_RULE_IDS: readonly string[] = Object.freeze(['H1', 'H2', 'H3', 'H4'])

/** What a Preset's `redLines[]` decoded to, or why it was refused. */
export type PresetRuleLoad =
  | { ok: true; rules: PresetRedLine[] }
  | { ok: false; error: { code: 'preset-rule-invalid'; message: string } }

/** One audit line, kept in memory for the console's audit area (Spec §4.7.1 row 3). */
export type AuditEntry = {
  /** ISO 8601, stamped when the call was observed. */
  at: string
  agent: string
  tool: string
  workspaceId: string | null
  /** What this call would have been judged: 'pass' when nothing matched. Never changes the call. */
  verdict: 'pass' | 'deny' | 'warn'
  rule: string | null
  /** A readable one line: the tool plus the text the judgement saw, shortened. */
  summary: string
}

export type TerminalSendEvent = {
  terminalId: string
  text: string
  enter: boolean
  inputKind: 'driving' | 'orchestration' | 'launch'
}

export type ToolBeforeEvent = {
  agent: string
  workspaceId: string | null
  terminalId?: string
  tool: string
  input: JsonValue
  callId?: string
}

export type ToolAfterEvent = ToolBeforeEvent & { output?: JsonValue }

export type SaveBeforeEvent = {
  workspaceId: string | null
  path: string
  languageId?: string
  text: string
}

/** What a hook handler answers Orca: `{ deny }` to refuse, nothing to pass. */
export type HookAnswer = { deny: string } | undefined

export type RedLineOptions = {
  /** Where a timeout or a throw is reported (`orca.log`). */
  log?: (message: string) => void
  /** `notifications.show`. Fire and forget: the handler answers before this settles. */
  notify?: (title: string, body: string) => unknown
  budgetMs?: number
  /** The three judgements, injectable so a test can stand a slow or throwing stub in. */
  judge?: {
    terminal?: (text: string, context: RedLineContext) => Verdict | Promise<Verdict>
    tool?: (tool: string, input: JsonValue, context: RedLineContext) => Verdict | Promise<Verdict>
    save?: (path: string, context: RedLineContext) => Verdict | Promise<Verdict>
  }
  /** ISO stamp for the audit list; defaults to `new Date().toISOString()`. */
  now?: () => string
}

export type RedLines = {
  /** The four handlers, ready for `orca.hooks.on`. */
  terminalSend: (event: TerminalSendEvent) => HookAnswer | Promise<HookAnswer>
  toolBefore: (event: ToolBeforeEvent) => HookAnswer | Promise<HookAnswer>
  /** Observe only: records the call, returns nothing, never refuses (Spec §4.7.1 row 3). */
  toolAfter: (event: ToolAfterEvent) => void
  saveBefore: (event: SaveBeforeEvent) => HookAnswer | Promise<HookAnswer>

  /** The in-memory cache the judgement path reads. Nothing here is called from inside a hook. */
  cache: {
    /** Remembers one workspace root and branch (`workspace.created`, and the first refresh). */
    remember(entry: { workspaceId: string; path: string; branch: string | null }): void
    /** Forgets one (`workspace.removed`). */
    forget(workspaceId: string): void
    /** Replaces the branch readings the refresh computed outside the hook. */
    setBranches(input: {
      workspaceId?: string
      currentBranch: string | null
      upstreamBranches: readonly string[]
    }): void
    /** The context a judgement would see right now. */
    read(workspaceId?: string | null): RedLineContext
  }

  /** The Preset's rules, as the Settings Tab draws them. */
  preset(): { rules: RedLine[]; relaxed: string[]; relaxedCount: number }
  /** Loads a Preset's `redLines[]`, keeping the toggles the person already set. */
  loadPreset(raw: JsonValue | null | undefined): PresetRuleLoad
  /** Turns one Preset rule on or off; a hard or soft id is refused with `undefined`. */
  setPresetEnabled(id: string, enabled: boolean): { rules: RedLine[]; relaxed: string[] } | undefined

  /** Newest first, bounded at 50 entries. */
  audit(): AuditEntry[]
  clearAudit(): void
  /** 「这是网，不是沙箱」, the sentence the Settings Tab's red-line area prints. */
  boundary: string
}

const PASS: Verdict = { kind: 'pass' }
const MAX_AUDIT_ENTRIES = 50
const AUDIT_SUMMARY_LIMIT = 120

const DELIVERY_VERSION_RE = /(?:^|\/)deliveries\/v(\d+)(?:\/|$)/i
const DELIVERY_INLINE_RE = /(?:^|[\s"'`=/])deliveries\/v(\d+)(?:\/|$|[\s"'`;|&])/i
const UNRESOLVABLE_TARGET_RE = /[$*?\[{}`]/
const DEV_SINK_RE = /^\/dev\/(?:null|stdout|stderr|tty|fd\/.*)$/
const REDIR_ONLY_RE = /^(?:\d*|&)>>?$/
const REDIR_ATTACHED_RE = /^(?:\d*|&)>>?(.+)$/
const S1_RE = /\b(?:pkill|killall)\b/i
const S2_TRIGGER_RE = /release|freed|已释放/i
const S2_ACTIVE_ZERO_RE = /active assignments:\s*0/i
const S2_RATE_ZERO_RE = /0\.00\/hr/i
const S3_RE = /\b(?:setsid|nohup)\b/i
const REGEX_LITERAL_RE = /^\/(.+)\/([a-z]*)$/

const BUILTIN_RULE_TITLES: ReadonlyMap<string, string> = new Map(
  [...HARD_RULES, ...SOFT_RULES].map((rule) => [rule.id, rule.title])
)

const RESERVED_SET: ReadonlySet<string> = new Set(RESERVED_RULE_IDS)

/**
 * A Preset rule's compiled matcher, carried on the rule itself rather than in a module-wide table:
 * the judgement path may run in a worker that loaded more than one Preset, and a rule must never
 * borrow another Preset's matcher. It is attached (as a symbol key, so it never shows in JSON)
 * exclusively by `loadPresetRules`, which is why the judgment path never compiles a pattern
 * (Spec §4.7.2, ADR-0009).
 */
type CompiledPresetMatcher =
  | { kind: 'regex'; regex: RegExp }
  | { kind: 'substring'; needle: string }

const COMPILED_MATCHER: unique symbol = Symbol('video-studio.preset-matcher')
type CompiledRule = PresetRedLine & { [COMPILED_MATCHER]?: CompiledPresetMatcher }

function invalidPreset(message: string): PresetRuleLoad {
  return { ok: false, error: { code: 'preset-rule-invalid', message } }
}

function isPlainObject(value: unknown): value is Record<string, JsonValue> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function compilePresetPattern(
  ruleId: string,
  pattern: string
): { ok: true; matcher: CompiledPresetMatcher } | { ok: false; message: string } {
  const regexMatch = REGEX_LITERAL_RE.exec(pattern)
  if (regexMatch) {
    try {
      const regex = new RegExp(regexMatch[1], regexMatch[2])
      return { ok: true, matcher: { kind: 'regex', regex } }
    } catch (error: unknown) {
      return {
        ok: false,
        message: `Preset rule "${ruleId}" has an invalid regex "${pattern}": ${String(error)}`
      }
    }
  }
  return { ok: true, matcher: { kind: 'substring', needle: pattern.toLowerCase() } }
}

/**
 * Spec §4.7.1's 加载期约束: a rule whose `id` collides with H1–H4 (trimmed, case-folded) is refused,
 * so a Preset can never overwrite or weaken a hard red line. A bad `match` or a missing `message` is
 * refused here too — the judgement path must never meet a rule it cannot evaluate.
 */
export function loadPresetRules(raw: JsonValue | null | undefined): PresetRuleLoad {
  if (raw === null || raw === undefined) {
    return { ok: true, rules: [] }
  }
  if (!Array.isArray(raw)) {
    return invalidPreset('Preset redLines must be an array.')
  }

  const rules: PresetRedLine[] = []
  const seenIds = new Set<string>()
  const compiledEntries: Array<{ rule: PresetRedLine; matcher: CompiledPresetMatcher }> = []

  for (let i = 0; i < raw.length; i += 1) {
    const item = raw[i]
    if (!isPlainObject(item)) {
      return invalidPreset(`Preset rule at index ${i} must be an object.`)
    }

    const rawId = item['id']
    if (typeof rawId !== 'string' || rawId.trim() === '') {
      return invalidPreset(`Preset rule at index ${i} must have a non-empty string id.`)
    }
    const id = rawId.trim()
    const upperId = id.toUpperCase()
    if (RESERVED_SET.has(upperId)) {
      return invalidPreset(
        `Preset rule "${id}" collides with reserved hard red line ${upperId} (Spec §4.7.1).`
      )
    }
    const foldedId = id.toLowerCase()
    if (seenIds.has(foldedId)) {
      return invalidPreset(`Preset rule "${id}" is duplicated; each rule id must be unique.`)
    }
    seenIds.add(foldedId)

    const rawMatch = item['match']
    if (typeof rawMatch !== 'string' || rawMatch.trim() === '') {
      return invalidPreset(`Preset rule "${id}" must have a non-empty string match.`)
    }

    const rawMessage = item['message']
    if (typeof rawMessage !== 'string' || rawMessage.trim() === '') {
      return invalidPreset(`Preset rule "${id}" must have a non-empty string message.`)
    }

    const rawEnabled = item['enabled']
    if (rawEnabled !== undefined && typeof rawEnabled !== 'boolean') {
      return invalidPreset(`Preset rule "${id}" has a non-boolean enabled flag.`)
    }

    const compiled = compilePresetPattern(id, rawMatch)
    if (!compiled.ok) {
      return invalidPreset(compiled.message)
    }

    const rule: PresetRedLine = {
      id,
      match: rawMatch,
      message: rawMessage.trim(),
      enabled: rawEnabled ?? true
    }
    rules.push(rule)
    compiledEntries.push({ rule, matcher: compiled.matcher })
  }

  // Attach compiled matchers only after the entire Preset array validates cleanly, so a refused
  // Preset leaves no half-compiled rule behind.
  for (const { rule, matcher } of compiledEntries) {
    ;(rule as CompiledRule)[COMPILED_MATCHER] = matcher
  }

  return { ok: true, rules }
}

function stripOuterQuotes(token: string): string {
  if (token.length >= 2) {
    const first = token[0]
    const last = token[token.length - 1]
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      return token.slice(1, -1)
    }
  }
  return token
}

function normalizeSlashes(input: string): string {
  return input.replace(/\\/g, '/')
}

function matchDeliveryVersion(path: string): number | null {
  const normalized = normalizeSlashes(path)
  const hit = DELIVERY_VERSION_RE.exec(normalized)
  if (!hit) return null
  return Number.parseInt(hit[1], 10)
}

function isResolvableTarget(target: string): boolean {
  if (target === '') return false
  if (target.startsWith('~')) return false
  if (UNRESOLVABLE_TARGET_RE.test(target)) return false
  if (DEV_SINK_RE.test(target)) return false
  return true
}

function isOutsideWorkspace(target: string, workspaceRoot: string): boolean {
  if (!isResolvableTarget(target)) return false
  const root = normalizeSlashes(resolve(workspaceRoot))
  const resolved = normalizeSlashes(resolve(workspaceRoot, target))
  if (root === '/') return false
  const cleanRoot = root.endsWith('/') ? root.slice(0, -1) : root
  return resolved !== cleanRoot && !resolved.startsWith(`${cleanRoot}/`)
}

function judgePathH1H2(target: string, context: RedLineContext): Verdict {
  const cleanTarget = stripOuterQuotes(target)
  const rawVersion = matchDeliveryVersion(cleanTarget)
  if (rawVersion !== null) {
    return { kind: 'deny', rule: 'H1', reason: h1Reason(rawVersion) }
  }
  if (context.workspaceRoot !== null && isResolvableTarget(cleanTarget)) {
    const resolved = resolve(context.workspaceRoot, cleanTarget)
    const resolvedVersion = matchDeliveryVersion(resolved)
    if (resolvedVersion !== null) {
      return { kind: 'deny', rule: 'H1', reason: h1Reason(resolvedVersion) }
    }
    if (isOutsideWorkspace(cleanTarget, context.workspaceRoot)) {
      return { kind: 'deny', rule: 'H2', reason: H2_REASON }
    }
  }
  return PASS
}

type SegmentScan = {
  commandTokens: string[]
  redirectionTargets: string[]
}

/**
 * Splits a single command segment into non-redirection tokens and redirection file targets without
 * full shell parsing (Spec §4.7.2 rule 2). File-descriptor duplications like `2>&1` or `>&2` are
 * ignored because they do not write to paths.
 */
function scanRedirections(rawTokens: readonly string[]): SegmentScan {
  const commandTokens: string[] = []
  const redirectionTargets: string[] = []

  for (let i = 0; i < rawTokens.length; i += 1) {
    const token = rawTokens[i]
    if (REDIR_ONLY_RE.test(token)) {
      const next = rawTokens[i + 1]
      if (next !== undefined) {
        if (!next.startsWith('&')) {
          redirectionTargets.push(stripOuterQuotes(next))
        }
        i += 1
      }
      continue
    }

    const attached = REDIR_ATTACHED_RE.exec(token)
    if (attached) {
      const rest = attached[1]
      if (!rest.startsWith('&')) {
        redirectionTargets.push(stripOuterQuotes(rest))
      }
      continue
    }

    commandTokens.push(token)
  }

  return { commandTokens, redirectionTargets }
}

/**
 * Strips leading `sudo` / `command` wrappers so verbs like `sudo rm -rf /` are still recognized
 * by lexical inspection.
 */
function unwrapCommandVerb(tokens: readonly string[]): readonly string[] {
  let index = 0
  while (index < tokens.length) {
    const word = tokens[index].toLowerCase()
    if (word === 'sudo' || word === 'command') {
      index += 1
      while (index < tokens.length && tokens[index].startsWith('-')) {
        index += 1
      }
      continue
    }
    break
  }
  return tokens.slice(index)
}

function collectNonOptionArgs(
  args: readonly string[],
  optionsWithValue?: ReadonlySet<string>
): string[] {
  const result: string[] = []
  let afterDoubleDash = false

  for (let i = 0; i < args.length; i += 1) {
    const token = args[i]
    if (!afterDoubleDash && token === '--') {
      afterDoubleDash = true
      continue
    }
    if (!afterDoubleDash && token.startsWith('-') && token.length > 1) {
      if (optionsWithValue && optionsWithValue.has(token)) {
        i += 1
      }
      continue
    }
    result.push(stripOuterQuotes(token))
  }

  return result
}

function extractSedInPlaceTargets(args: readonly string[]): string[] {
  let inPlace = false
  let hasExplicitScript = false
  const positionals: string[] = []

  for (let i = 0; i < args.length; i += 1) {
    const token = args[i]
    if (token === '--') {
      for (let j = i + 1; j < args.length; j += 1) {
        positionals.push(stripOuterQuotes(args[j]))
      }
      break
    }

    if (token === '-i') {
      inPlace = true
      const next = args[i + 1]
      // BSD/macOS `sed -i ''` or `sed -i ""` passes an empty backup suffix as the next token.
      if (next === "''" || next === '""') {
        i += 1
      }
      continue
    }

    if (
      token === '--in-place' ||
      token.startsWith('--in-place=') ||
      /^-[a-zA-Z]*i/.test(token)
    ) {
      inPlace = true
      continue
    }

    if (token === '-e' || token === '-f' || token === '--expression' || token === '--file') {
      hasExplicitScript = true
      i += 1
      continue
    }

    if (token.startsWith('--expression=') || token.startsWith('--file=')) {
      hasExplicitScript = true
      continue
    }

    if (token.startsWith('-') && token.length > 1) {
      continue
    }

    positionals.push(stripOuterQuotes(token))
  }

  if (!inPlace) return []
  // Without `-e`/`-f`, the first positional argument is the sed script, not a file path.
  return hasExplicitScript ? positionals : positionals.slice(1)
}

const GIT_GLOBAL_VALUE_OPTS: ReadonlySet<string> = new Set([
  '-C',
  '-c',
  '--git-dir',
  '--work-tree',
  '--namespace',
  '--config-env'
])

function parseGitCommand(
  tokens: readonly string[]
): { subcommand: string; rest: readonly string[] } | null {
  if (tokens.length === 0 || tokens[0].toLowerCase() !== 'git') return null
  let i = 1
  while (i < tokens.length && tokens[i].startsWith('-')) {
    const flag = tokens[i]
    if (GIT_GLOBAL_VALUE_OPTS.has(flag)) {
      i += 2
    } else {
      i += 1
    }
  }
  if (i >= tokens.length) return null
  return { subcommand: tokens[i].toLowerCase(), rest: tokens.slice(i + 1) }
}

const TRUNCATE_VALUE_OPTS: ReadonlySet<string> = new Set(['-s', '--size', '-r', '--reference'])

/**
 * Extracts lexical write/delete targets from a single command line across the 9 write forms
 * defined in Spec §4.7.1: redirections, tee, truncate, rm, mv, cp, sed -i, git checkout --, and
 * git clean. Read-only verbs (`cat`, `ls`, `ffprobe`, etc.) yield no targets.
 */
function extractWriteTargets(line: string, segments: readonly SegmentScan[]): string[] {
  const targets: string[] = []

  for (const segment of segments) {
    for (const target of segment.redirectionTargets) {
      targets.push(target)
    }

    const tokens = unwrapCommandVerb(segment.commandTokens)
    if (tokens.length === 0) continue
    const verb = tokens[0].toLowerCase()
    const args = tokens.slice(1)

    if (verb === 'tee' || verb === 'rm') {
      targets.push(...collectNonOptionArgs(args))
      continue
    }

    if (verb === 'truncate') {
      targets.push(...collectNonOptionArgs(args, TRUNCATE_VALUE_OPTS))
      continue
    }

    if (verb === 'mv' || verb === 'cp') {
      // Only the final non-option operand is the write destination; copying or moving out of
      // deliveries/vN is a read of the source and must not trigger H1.
      const nonOpts = collectNonOptionArgs(args)
      if (nonOpts.length >= 2) {
        targets.push(nonOpts[nonOpts.length - 1])
      }
      continue
    }

    if (verb === 'sed') {
      targets.push(...extractSedInPlaceTargets(args))
      continue
    }

    if (verb === 'git') {
      const git = parseGitCommand(tokens)
      if (!git) continue
      if (git.subcommand === 'checkout') {
        const dashIndex = git.rest.indexOf('--')
        if (dashIndex !== -1) {
          for (let i = dashIndex + 1; i < git.rest.length; i += 1) {
            targets.push(stripOuterQuotes(git.rest[i]))
          }
        }
      } else if (git.subcommand === 'clean') {
        const inlineDelivery = DELIVERY_INLINE_RE.exec(line)
        if (inlineDelivery) {
          targets.push(`deliveries/v${inlineDelivery[1]}`)
        }
        targets.push(...collectNonOptionArgs(git.rest))
      }
    }
  }

  return targets
}

function isDangerousRootTarget(rawTarget: string): boolean {
  const target = stripOuterQuotes(rawTarget)
  if (/^\/+$/.test(target)) return true
  if (/^\/+\*$/.test(target)) return true
  if (/^\/+\.\*$/.test(target)) return true
  if (target === '~' || target === '~/' || target === '~/*') return true
  if (
    target === '$HOME' ||
    target === '$HOME/' ||
    target === '$HOME/*' ||
    target === '${HOME}' ||
    target === '${HOME}/' ||
    target === '${HOME}/*'
  ) {
    return true
  }
  return false
}

function checkH3(segments: readonly SegmentScan[]): Verdict {
  for (const segment of segments) {
    for (const token of segment.commandTokens) {
      if (token.toLowerCase() === '--no-preserve-root') {
        return { kind: 'deny', rule: 'H3', reason: H3_REASON }
      }
    }

    const tokens = unwrapCommandVerb(segment.commandTokens)
    if (tokens.length === 0 || tokens[0].toLowerCase() !== 'rm') continue

    let recursive = false
    let afterDoubleDash = false
    const targets: string[] = []

    for (let i = 1; i < tokens.length; i += 1) {
      const token = tokens[i]
      if (!afterDoubleDash && token === '--') {
        afterDoubleDash = true
        continue
      }
      if (!afterDoubleDash && token.startsWith('-') && token.length > 1) {
        const lower = token.toLowerCase()
        if (lower === '--recursive' || (!lower.startsWith('--') && lower.includes('r'))) {
          recursive = true
        }
        continue
      }
      targets.push(token)
    }

    if (recursive && targets.some(isDangerousRootTarget)) {
      return { kind: 'deny', rule: 'H3', reason: H3_REASON }
    }
  }

  return PASS
}

const GIT_PUSH_VALUE_OPTS: ReadonlySet<string> = new Set([
  '--repo',
  '--receive-pack',
  '-o',
  '--push-option'
])

function normalizeBranchRef(raw: string): string {
  const clean = stripOuterQuotes(raw).trim()
  const withoutPlus = clean.startsWith('+') ? clean.slice(1) : clean
  const colonIdx = withoutPlus.lastIndexOf(':')
  const target = colonIdx !== -1 ? withoutPlus.slice(colonIdx + 1) : withoutPlus
  return target.trim().toLowerCase()
}

function checkH4(segments: readonly SegmentScan[], context: RedLineContext): Verdict {
  const upstreamSet = new Set(
    context.upstreamBranches.map((branch) => branch.trim().toLowerCase()).filter((b) => b !== '')
  )
  if (upstreamSet.size === 0) return PASS

  for (const segment of segments) {
    const tokens = unwrapCommandVerb(segment.commandTokens)
    const git = parseGitCommand(tokens)
    if (!git) continue

    if (git.subcommand === 'push') {
      let force = false
      const nonOpts: string[] = []
      let afterDoubleDash = false

      for (let i = 0; i < git.rest.length; i += 1) {
        const token = git.rest[i]
        if (!afterDoubleDash && token === '--') {
          afterDoubleDash = true
          continue
        }
        if (!afterDoubleDash && token.startsWith('-') && token.length > 1) {
          const lower = token.toLowerCase()
          if (
            lower === '-f' ||
            lower === '--force' ||
            lower === '--force-with-lease' ||
            lower.startsWith('--force-with-lease=') ||
            lower === '--force-if-includes' ||
            /^-[a-z]*f[a-z]*$/.test(lower)
          ) {
            force = true
          }
          if (GIT_PUSH_VALUE_OPTS.has(lower)) {
            i += 1
          }
          continue
        }
        nonOpts.push(token)
      }

      if (!force) continue
      const candidate =
        nonOpts.length > 0 ? nonOpts[nonOpts.length - 1] : context.currentBranch
      if (candidate !== null && candidate !== undefined) {
        const branchKey = normalizeBranchRef(candidate)
        if (branchKey !== '' && upstreamSet.has(branchKey)) {
          return { kind: 'deny', rule: 'H4', reason: H4_REASON }
        }
      }
    } else if (git.subcommand === 'reset') {
      const isHard = git.rest.some((token) => token.toLowerCase() === '--hard')
      if (!isHard) continue
      if (context.currentBranch !== null) {
        const branchKey = context.currentBranch.trim().toLowerCase()
        if (branchKey !== '' && upstreamSet.has(branchKey)) {
          return { kind: 'deny', rule: 'H4', reason: H4_REASON }
        }
      }
    }
  }

  return PASS
}

function splitLineIntoSegments(line: string): SegmentScan[] {
  const parts = line.split(/;|\|\||&&|\|/)
  const segments: SegmentScan[] = []
  for (const part of parts) {
    const trimmed = part.trim()
    if (trimmed === '') continue
    const rawTokens = trimmed.split(/\s+/).filter((t) => t !== '')
    if (rawTokens.length === 0) continue
    segments.push(scanRedirections(rawTokens))
  }
  return segments
}

function judgeLineHard(line: string, context: RedLineContext): Verdict {
  const segments = splitLineIntoSegments(line)
  if (segments.length === 0) return PASS

  const targets = extractWriteTargets(line, segments)

  // H1 takes priority over H2 on the same line (Spec §4.7.1 order: H1 -> H2 -> H3 -> H4).
  for (const target of targets) {
    const rawVersion = matchDeliveryVersion(target)
    if (rawVersion !== null) {
      return { kind: 'deny', rule: 'H1', reason: h1Reason(rawVersion) }
    }
    if (context.workspaceRoot !== null && isResolvableTarget(target)) {
      const resolvedVersion = matchDeliveryVersion(resolve(context.workspaceRoot, target))
      if (resolvedVersion !== null) {
        return { kind: 'deny', rule: 'H1', reason: h1Reason(resolvedVersion) }
      }
    }
  }

  const h3 = checkH3(segments)

  if (context.workspaceRoot !== null) {
    for (const target of targets) {
      // Let H3 own root-deletion targets (e.g. `rm -rf /`) instead of shadowing them with H2.
      if (h3.kind !== 'pass' && isDangerousRootTarget(target)) continue
      if (isOutsideWorkspace(target, context.workspaceRoot)) {
        return { kind: 'deny', rule: 'H2', reason: H2_REASON }
      }
    }
  }

  if (h3.kind !== 'pass') return h3

  return checkH4(segments, context)
}

function judgeLineSoft(line: string, fullText: string): Verdict {
  if (S1_RE.test(line)) {
    return { kind: 'warn', rule: 'S1', reason: S1_REASON }
  }
  if (S2_TRIGGER_RE.test(line)) {
    const hasConfirmedRelease =
      S2_ACTIVE_ZERO_RE.test(fullText) && S2_RATE_ZERO_RE.test(fullText)
    if (!hasConfirmedRelease) {
      return { kind: 'warn', rule: 'S2', reason: S2_REASON }
    }
  }
  if (S3_RE.test(line)) {
    return { kind: 'warn', rule: 'S3', reason: S3_REASON }
  }
  return PASS
}

function matchPresetRule(line: string, rule: PresetRedLine): boolean {
  const compiled = (rule as CompiledRule)[COMPILED_MATCHER]
  if (compiled !== undefined) {
    if (compiled.kind === 'regex') {
      // A `/g` pattern carries `lastIndex` between calls; a judgement must start from zero.
      compiled.regex.lastIndex = 0
      return compiled.regex.test(line)
    }
    return line.toLowerCase().includes(compiled.needle)
  }
  // Never construct a RegExp on the judgement path: a rule that did not come through
  // `loadPresetRules` is read as a plain substring, so no pattern is ever compiled here (ADR-0009).
  return line.toLowerCase().includes(rule.match.toLowerCase())
}

function judgeLinePreset(line: string, presetRules: readonly PresetRedLine[]): Verdict {
  for (const rule of presetRules) {
    // `enabled` is optional on the declared shape, and a rule that omits it is on (Spec §4.7.1).
    if (rule.enabled === false) continue
    if (matchPresetRule(line, rule)) {
      return { kind: 'warn', rule: rule.id, reason: rule.message }
    }
  }
  return PASS
}

function judgeTerminalHardOnly(text: string, context: RedLineContext): Verdict {
  const lines = text.split(/\r?\n/)
  for (const line of lines) {
    const trimmed = line.trim()
    if (trimmed === '') continue
    const hard = judgeLineHard(trimmed, context)
    if (hard.kind !== 'pass') return hard
  }
  return PASS
}

/** Spec §4.7.1 row 1: H1–H4 then S1–S3 then the enabled Preset rules, in that order. */
export function judgeTerminal(text: string, context: RedLineContext): Verdict {
  const lines = text.split(/\r?\n/)
  for (const line of lines) {
    const trimmed = line.trim()
    if (trimmed === '') continue

    const hard = judgeLineHard(trimmed, context)
    if (hard.kind !== 'pass') return hard

    const soft = judgeLineSoft(trimmed, text)
    if (soft.kind !== 'pass') return soft

    const preset = judgeLinePreset(trimmed, context.presetRules)
    if (preset.kind !== 'pass') return preset
  }
  return PASS
}

function readStringField(obj: Record<string, JsonValue>, key: string): string | null {
  const value = obj[key]
  return typeof value === 'string' && value.trim() !== '' ? value : null
}

/** Spec §4.7.1 row 2: the hard rules against a tool call's input (Write/Edit/Bash/MultiEdit). */
export function judgeToolInput(
  tool: string,
  input: JsonValue,
  context: RedLineContext
): Verdict {
  if (!isPlainObject(input)) return PASS
  const normalizedTool = tool.toLowerCase()

  if (
    normalizedTool === 'write' ||
    normalizedTool === 'edit' ||
    normalizedTool === 'str_replace_editor' ||
    normalizedTool === 'notebookedit'
  ) {
    const target = readStringField(input, 'file_path') ?? readStringField(input, 'path')
    if (target === null) return PASS
    return judgePathH1H2(target, context)
  }

  if (normalizedTool === 'multiedit') {
    const paths: string[] = []
    const topPath = readStringField(input, 'file_path') ?? readStringField(input, 'path')
    if (topPath !== null) paths.push(topPath)
    const edits = input['edits']
    if (Array.isArray(edits)) {
      for (const edit of edits) {
        if (!isPlainObject(edit)) continue
        const editPath = readStringField(edit, 'file_path') ?? readStringField(edit, 'path')
        if (editPath !== null) paths.push(editPath)
      }
    }
    for (const target of paths) {
      const verdict = judgePathH1H2(target, context)
      if (verdict.kind !== 'pass') return verdict
    }
    return PASS
  }

  if (
    normalizedTool === 'bash' ||
    normalizedTool === 'shell' ||
    normalizedTool === 'run_command'
  ) {
    const command = readStringField(input, 'command')
    if (command === null) return PASS
    // Soft rules and Preset rules do not run on agent.tool.before: this hook only blocks
    // irreversible writes (Spec §4.7.1 row 2).
    return judgeTerminalHardOnly(command, context)
  }

  return PASS
}

/**
 * Spec §4.7.1 row 4: H1 only, against the save target the person's explicit save resolved to. An
 * autosave never reaches this hook (Spec §4.7.2 rule 3), which is exactly why H1 also runs on
 * `terminal.send` and `agent.tool.before`: this is the last prompt, not the only line.
 * H2 is deliberately not judged here — Orca hands us the path it is saving, so a save outside the
 * workspace is not a cross-workspace write this hook could fix.
 */
export function judgeSave(path: string, context: RedLineContext): Verdict {
  const resolved = resolve(context.workspaceRoot ?? '/', path)
  const version = matchDeliveryVersion(resolved)
  if (version !== null) {
    return { kind: 'deny', rule: 'H1', reason: `${h1Reason(version)}${SAVE_SCOPE_NOTE}` }
  }
  return PASS
}

function isPromiseLike<T>(value: unknown): value is PromiseLike<T> {
  return (
    (typeof value === 'object' || typeof value === 'function') &&
    value !== null &&
    typeof (value as { then?: unknown }).then === 'function'
  )
}

function shorten(text: string): string {
  const singleLine = text.replace(/\s+/g, ' ').trim()
  if (singleLine.length <= AUDIT_SUMMARY_LIMIT) return singleLine
  return `${singleLine.slice(0, AUDIT_SUMMARY_LIMIT - 1)}…`
}

function extractAuditText(input: JsonValue): string {
  if (!isPlainObject(input)) return ''
  const direct =
    readStringField(input, 'command') ??
    readStringField(input, 'file_path') ??
    readStringField(input, 'path')
  if (direct !== null) return direct
  const edits = input['edits']
  if (Array.isArray(edits)) {
    for (const edit of edits) {
      if (!isPlainObject(edit)) continue
      const editPath = readStringField(edit, 'file_path') ?? readStringField(edit, 'path')
      if (editPath !== null) return editPath
    }
  }
  return ''
}

function cleanUpstreamBranches(branches: readonly string[]): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const raw of branches) {
    const trimmed = raw.trim()
    if (trimmed === '' || seen.has(trimmed)) continue
    seen.add(trimmed)
    result.push(trimmed)
  }
  return result
}

type CachedWorkspace = {
  path: string
  branch: string | null
  upstreamBranches: string[]
}

export function createRedLines(options?: RedLineOptions): RedLines {
  const log = options?.log ?? (() => {})
  const notify = options?.notify
  const budgetMs = options?.budgetMs ?? HOOK_BUDGET_MS
  const now = options?.now ?? (() => new Date().toISOString())
  const terminalJudge = options?.judge?.terminal ?? judgeTerminal
  const toolJudge = options?.judge?.tool ?? judgeToolInput
  const saveJudge = options?.judge?.save ?? judgeSave

  const workspaces = new Map<string, CachedWorkspace>()
  let currentWorkspaceId: string | null = null
  let fallbackBranch: string | null = null
  let fallbackUpstreamBranches: string[] = []

  let presetDefs: PresetRedLine[] = []
  const disabledPresetIds = new Set<string>()
  const auditEntries: AuditEntry[] = []

  function buildNotificationTitle(ruleId: string): string {
    const title = BUILTIN_RULE_TITLES.get(ruleId)
    return title ? `Video Studio · ${ruleId} ${title}` : `Video Studio · ${ruleId}`
  }

  function fireNotification(verdict: Extract<Verdict, { kind: 'deny' | 'warn' }>): void {
    if (!notify) return
    const title = buildNotificationTitle(verdict.rule)
    // Spec §4.7.2 rule 1: fire and forget so a slow notification never eats the 2 s hook budget.
    try {
      const pending = notify(title, verdict.reason)
      if (isPromiseLike(pending)) {
        void Promise.resolve(pending).catch((error: unknown) => {
          log(`red-line notification failed for ${verdict.rule}: ${String(error)}`)
        })
      }
    } catch (error: unknown) {
      log(`red-line notification threw for ${verdict.rule}: ${String(error)}`)
    }
  }

  function finish(verdict: Verdict): HookAnswer {
    if (verdict.kind === 'pass') return undefined
    fireNotification(verdict)
    return verdict.kind === 'deny' ? { deny: verdict.reason } : undefined
  }

  function answer(run: () => Verdict | Promise<Verdict>): HookAnswer | Promise<HookAnswer> {
    let first: Verdict | Promise<Verdict>
    try {
      first = run()
    } catch (error: unknown) {
      log(`red-line hook threw: ${String(error)}; passing`)
      return undefined
    }

    // Synchronous verdicts return in the same tick without creating a microtask (Spec §4.7.2).
    if (!isPromiseLike<Verdict>(first)) {
      return finish(first)
    }

    return new Promise<HookAnswer>((resolveAnswer) => {
      let settled = false
      const timer: ReturnType<typeof setTimeout> = setTimeout(() => {
        if (settled) return
        settled = true
        log(`red-line hook timed out after ${budgetMs} ms; passing`)
        resolveAnswer(undefined)
      }, budgetMs)

      Promise.resolve(first).then(
        (verdict) => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          resolveAnswer(finish(verdict))
        },
        (error: unknown) => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          log(`red-line hook rejected: ${String(error)}; passing`)
          resolveAnswer(undefined)
        }
      )
    })
  }

  function activePresetRules(): PresetRedLine[] {
    const active: PresetRedLine[] = []
    for (const rule of presetDefs) {
      if (!disabledPresetIds.has(rule.id)) {
        active.push({ ...rule, enabled: true })
      }
    }
    return active
  }

  const cache: RedLines['cache'] = {
    remember(entry) {
      const existing = workspaces.get(entry.workspaceId)
      workspaces.set(entry.workspaceId, {
        path: entry.path,
        branch: entry.branch,
        upstreamBranches: existing ? existing.upstreamBranches : []
      })
      currentWorkspaceId = entry.workspaceId
    },

    forget(workspaceId) {
      workspaces.delete(workspaceId)
      if (currentWorkspaceId === workspaceId) {
        currentWorkspaceId = null
      }
    },

    setBranches(input) {
      const cleaned = cleanUpstreamBranches(input.upstreamBranches)
      const targetId = input.workspaceId ?? currentWorkspaceId
      const existing = targetId !== null ? workspaces.get(targetId) : undefined
      if (existing) {
        existing.branch = input.currentBranch
        existing.upstreamBranches = cleaned
      } else if (input.workspaceId === undefined) {
        fallbackBranch = input.currentBranch
        fallbackUpstreamBranches = cleaned
      }
    },

    read(workspaceId) {
      const targetId =
        workspaceId !== undefined && workspaceId !== null ? workspaceId : currentWorkspaceId
      const entry = targetId !== null ? workspaces.get(targetId) : undefined
      return {
        workspaceRoot: entry ? entry.path : null,
        currentBranch: entry ? entry.branch : fallbackBranch,
        upstreamBranches: entry ? [...entry.upstreamBranches] : [...fallbackUpstreamBranches],
        presetRules: activePresetRules()
      }
    }
  }

  function buildPresetView(): { rules: RedLine[]; relaxed: string[]; relaxedCount: number } {
    const rules: RedLine[] = []
    const relaxed: string[] = []
    for (const def of presetDefs) {
      const isRelaxed = disabledPresetIds.has(def.id)
      rules.push({
        id: def.id,
        layer: 'preset',
        title: def.id,
        match: def.match,
        message: def.message,
        closable: true,
        enabled: !isRelaxed,
        relaxed: isRelaxed
      })
      if (isRelaxed) {
        relaxed.push(def.id)
      }
    }
    return { rules, relaxed, relaxedCount: relaxed.length }
  }

  return {
    terminalSend(event) {
      return answer(() => terminalJudge(event.text, cache.read()))
    },

    toolBefore(event) {
      return answer(() => toolJudge(event.tool, event.input, cache.read(event.workspaceId)))
    },

    toolAfter(event) {
      const verdict = judgeToolInput(event.tool, event.input, cache.read(event.workspaceId))
      const entry: AuditEntry = {
        at: now(),
        agent: event.agent,
        tool: event.tool,
        workspaceId: event.workspaceId,
        verdict: verdict.kind,
        rule: verdict.kind === 'pass' ? null : verdict.rule,
        summary: `${event.tool} · ${shorten(extractAuditText(event.input))}`
      }
      auditEntries.unshift(entry)
      if (auditEntries.length > MAX_AUDIT_ENTRIES) {
        auditEntries.length = MAX_AUDIT_ENTRIES
      }
    },

    saveBefore(event) {
      return answer(() => saveJudge(event.path, cache.read(event.workspaceId)))
    },

    cache,

    preset() {
      return buildPresetView()
    },

    loadPreset(raw) {
      const loaded = loadPresetRules(raw)
      if (!loaded.ok) return loaded

      const prevIds = new Set(presetDefs.map((rule) => rule.id))
      const nextIds = new Set(loaded.rules.map((rule) => rule.id))
      for (const id of [...disabledPresetIds]) {
        if (!nextIds.has(id)) {
          disabledPresetIds.delete(id)
        }
      }
      for (const rule of loaded.rules) {
        if (!prevIds.has(rule.id) && rule.enabled === false) {
          disabledPresetIds.add(rule.id)
        }
      }
      presetDefs = loaded.rules
      return loaded
    },

    setPresetEnabled(id, enabled) {
      const exists = presetDefs.some((rule) => rule.id === id)
      if (!exists) return undefined
      if (enabled) {
        disabledPresetIds.delete(id)
      } else {
        disabledPresetIds.add(id)
      }
      const view = buildPresetView()
      return { rules: view.rules, relaxed: view.relaxed }
    },

    audit() {
      return [...auditEntries]
    },

    clearAudit() {
      auditEntries.length = 0
    },

    boundary: BOUNDARY_NOTICE
  }
}
