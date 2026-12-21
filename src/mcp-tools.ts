// The MCP tool and resource surface (Spec §4.6.1–§4.6.2, M3-2): twenty capability-named tools and
// five read-only resources over the existing kernel modules. Hidden behind this surface: how an
// Episode slug resolves to a folder on disk, which Stage routes to the eight-Port kernel versus the
// ninth `avatar-gpu` Port, how destructive tools default to Dry Run without touching disk, and how
// review state updates stay idempotent.
//
// This module contains no domain rules of its own: descriptor validation belongs to
// `src/descriptor.ts`, Stage transitions and fingerprints to `src/stages.ts`, Port planning and
// execution to `src/ports.ts` and `src/avatar-gpu.ts`, Acceptance judging to `src/acceptance.ts`,
// and Rerender impact computation to `src/review-editor.ts`. Keeping this file as a thin adapter
// ensures the MCP surface and the console panel can never drift on business judgment.
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import type { JsonValue } from 'orca'
import { readAcceptance, recordAcceptance } from './acceptance.ts'
import { adoptEpisode } from './adopt.ts'
import { planAvatarGpu, runAvatarGpu } from './avatar-gpu.ts'
import { migrateEpisode, readEpisode, writeEpisode, type JsonObject } from './descriptor.ts'
import { listIndex, scanIndex } from './index.ts'
import { PORT_NAMES, planPort, runPort, type PortName } from './ports.ts'
import { readReviewFolder, rerenderShots, type ReviewDocument } from './review-editor.ts'
import { cancelRunner } from './runner.ts'
import {
  STAGE_ORDER,
  stageFinish,
  stagePlan,
  stageRun,
  stageStatus,
  type StageName,
  type StageRow
} from './stages.ts'

export const TOOL_NAMES = [
  'video.episode.list',
  'video.episode.get',
  'video.episode.create',
  'video.episode.adopt',
  'video.episode.migrate',
  'video.stage.status',
  'video.stage.plan',
  'video.stage.run',
  'video.stage.cancel',
  'video.queue.status',
  'video.acceptance.check',
  'video.review.pull',
  'video.review.claim',
  'video.review.reply',
  'video.review.rerender',
  'video.delivery.publish',
  'video.hygiene.plan',
  'video.hygiene.clean',
  'video.preset.list',
  'video.preset.validate'
] as const

export type ToolName = (typeof TOOL_NAMES)[number]

export type ToolAnswer =
  | ({ ok: true } & Record<string, JsonValue | undefined>)
  | { ok: false; error: { code: string; message: string } }

export type ToolJsonSchema = {
  type: 'object'
  properties: Record<string, JsonValue>
  required?: string[]
}

export type ToolDefinition = {
  name: ToolName
  title: string
  description: string
  inputSchema: ToolJsonSchema
  annotations: { readOnlyHint: boolean; destructiveHint: boolean }
}

export type ResourceDefinition = {
  uri: string
  name: string
  title: string
  description: string
  mimeType: string
}

export type ToolStorage = {
  get(key: string): Promise<JsonValue | null>
  set(key: string, value: JsonValue): Promise<void>
}

export type ToolContext = {
  storage: ToolStorage
  root?: string | null
  pluginDir?: string | null
  queue?: { get(): Promise<JsonValue> } | null
  now?: () => Date
}

export type ResourceReadAnswer =
  | { ok: true; uri: string; mimeType: string; text: string }
  | { ok: false; error: { code: string; message: string } }

/** Kebab-case check shared by Episode slugs and Preset identifiers. */
const KEBAB_CASE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
/** Delivery versions are strictly positive integers prefixed with `v` (Spec §4.6.1). */
const DELIVERY_VERSION = /^v[1-9][0-9]*$/
/** Semver prefix check for Preset `version` fields. */
const SEMVER_PREFIX = /^\d+\.\d+\.\d+/

/** Whitelist of top-level keys accepted in `preset.json` (Spec §4.4.1). */
const PRESET_ALLOWED_KEYS = new Set([
  'id',
  'name',
  'version',
  'compatible',
  'providers',
  'gates',
  'templates',
  'theme',
  'aliases',
  'redLines',
  'settingsDefaults'
])

/** All nine kernel Port names, combining the eight in `src/ports.ts` with `avatar-gpu`. */
const ALL_PORT_NAMES = new Set<string>([...PORT_NAMES, 'avatar-gpu'])

/**
 * Nine-Stage to eight-Port mapping. `lip-sync` maps to `null` because it routes through the ninth
 * Port (`src/avatar-gpu.ts`) rather than `src/ports.ts`.
 */
const PORT_OF_STAGE: Record<StageName, PortName | null> = {
  script: 'script',
  voice: 'tts',
  'lip-sync': null,
  render: 'render',
  mix: 'audio-mix',
  qa: 'qa',
  review: 'review-desk',
  delivery: 'delivery',
  hygiene: 'hygiene'
}

const READ_ONLY_ANNOTATIONS = { readOnlyHint: true, destructiveHint: false } as const
const DESTRUCTIVE_ANNOTATIONS = { readOnlyHint: false, destructiveHint: true } as const

function dryRunSchema(effect: string): JsonValue {
  return {
    type: 'boolean',
    default: true,
    description: `Dry Run defaults to true and writes nothing; pass false to ${effect}.`
  }
}

export const MCP_TOOLS: readonly ToolDefinition[] = [
  {
    name: 'video.episode.list',
    title: 'List Episodes',
    description:
      'Lists indexed Episodes with preset binding, adoption flag, and summary state (failed > blocked > running > stale > pending > succeeded). Read-only.',
    inputSchema: {
      type: 'object',
      properties: {
        filter: {
          type: 'object',
          description: 'Optional filters by presetId, summary state, or adopted flag.',
          properties: {
            presetId: { type: 'string', description: 'Match Episodes bound to this Preset id.' },
            state: { type: 'string', description: 'Match Episodes with this summary state.' },
            adopted: { type: 'boolean', description: 'Match Episodes by whether adoptedFrom is present.' }
          }
        },
        limit: {
          type: 'integer',
          default: 20,
          description: 'Maximum number of Episode rows to return (default 20, maximum 100).'
        }
      }
    },
    annotations: READ_ONLY_ANNOTATIONS
  },
  {
    name: 'video.episode.get',
    title: 'Get Episode',
    description:
      'Reads one Episode descriptor, notices, sha256, nine-Stage status table, and summary state. Read-only.',
    inputSchema: {
      type: 'object',
      properties: {
        slug: { type: 'string', description: 'Episode kebab-case slug.' }
      },
      required: ['slug']
    },
    annotations: READ_ONLY_ANNOTATIONS
  },
  {
    name: 'video.episode.create',
    title: 'Create Episode',
    description:
      'Creates a new Episode folder and canonical episode.video.json with all nine Stages pending. Defaults to dryRun: true and writes nothing until dryRun: false.',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Human-readable Episode title.' },
        presetId: { type: 'string', description: 'Kebab-case Preset identifier to bind.' },
        dir: { type: 'string', description: 'Target directory path for the new Episode.' },
        slug: { type: 'string', description: 'Optional kebab-case slug; defaults to basename(dir).' },
        dryRun: dryRunSchema('create the directory and write episode.video.json')
      },
      required: ['title', 'presetId', 'dir']
    },
    annotations: DESTRUCTIVE_ANNOTATIONS
  },
  {
    name: 'video.episode.adopt',
    title: 'Adopt Episode',
    description:
      'Adopts an existing Episode folder by writing episode.video.json and nine Stage Run directories without moving files; migrating a legacy alias always leaves a .bak-<ISO8601> copy, which backup makes explicit. Defaults to dryRun: true.',
    inputSchema: {
      type: 'object',
      properties: {
        slug: { type: 'string', description: 'Kebab-case slug for the adopted Episode.' },
        sourceDir: { type: 'string', description: 'Path to the existing Episode folder.' },
        backup: {
          type: 'boolean',
          default: true,
          description: 'Legacy descriptor migrations always leave a .bak-<ISO8601> backup; this flag documents that guarantee.'
        },
        dryRun: dryRunSchema('write episode.video.json and Stage Run directories')
      },
      required: ['slug', 'sourceDir']
    },
    annotations: DESTRUCTIVE_ANNOTATIONS
  },
  {
    name: 'video.episode.migrate',
    title: 'Migrate Episode Descriptor',
    description:
      'Migrates a retired .chaoai.json alias to canonical episode.video.json while keeping a .bak-<ISO8601> backup. Defaults to dryRun: true and reports wouldMigrate without writing.',
    inputSchema: {
      type: 'object',
      properties: {
        slug: { type: 'string', description: 'Episode kebab-case slug.' },
        dryRun: dryRunSchema('copy the legacy alias to a backup and write episode.video.json')
      },
      required: ['slug']
    },
    annotations: DESTRUCTIVE_ANNOTATIONS
  },
  {
    name: 'video.stage.status',
    title: 'Stage Status',
    description:
      'Reads the nine-Stage status table (or a single named Stage) and summary state for an Episode. Read-only.',
    inputSchema: {
      type: 'object',
      properties: {
        slug: { type: 'string', description: 'Episode kebab-case slug.' },
        stage: { type: 'string', description: 'Optional Stage name to filter to a single row.' }
      },
      required: ['slug']
    },
    annotations: READ_ONLY_ANNOTATIONS
  },
  {
    name: 'video.stage.plan',
    title: 'Plan Stage',
    description:
      'Purely computes a Stage plan, input fingerprint, Port Jobs, and Gates without writing the descriptor or starting any Runner. Read-only.',
    inputSchema: {
      type: 'object',
      properties: {
        slug: { type: 'string', description: 'Episode kebab-case slug.' },
        stage: { type: 'string', description: 'One of the nine Stage names.' },
        force: { type: 'boolean', description: 'Plan a rerun even when the fingerprint already succeeded.' }
      },
      required: ['slug', 'stage']
    },
    annotations: READ_ONLY_ANNOTATIONS
  },
  {
    name: 'video.stage.run',
    title: 'Run Stage',
    description:
      'Plans or runs one Stage through its bound Port and records the Stage Run in episode.video.json. Dry Run is the default (dryRun: true); pass dryRun: false to start a Job and write the Stage Run.',
    inputSchema: {
      type: 'object',
      properties: {
        slug: { type: 'string', description: 'Episode kebab-case slug.' },
        stage: { type: 'string', description: 'One of the nine Stage names.' },
        jobIds: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional list of planned Job ids to run.'
        },
        force: { type: 'boolean', description: 'Run even when the Stage fingerprint already succeeded.' },
        dryRun: dryRunSchema('start the Job and record the Stage Run')
      },
      required: ['slug', 'stage']
    },
    annotations: DESTRUCTIVE_ANNOTATIONS
  },
  {
    name: 'video.stage.cancel',
    title: 'Cancel Stage Run',
    description:
      'Cancels a currently running Stage via its recorded Runner handle, or reports nothing-to-cancel when idle. Executes immediately with no dryRun parameter.',
    inputSchema: {
      type: 'object',
      properties: {
        slug: { type: 'string', description: 'Episode kebab-case slug.' },
        stage: { type: 'string', description: 'One of the nine Stage names.' },
        runId: { type: 'string', description: 'Optional Stage Run identifier for context.' }
      },
      required: ['slug', 'stage']
    },
    annotations: DESTRUCTIVE_ANNOTATIONS
  },
  {
    name: 'video.queue.status',
    title: 'Queue Status',
    description:
      'Returns the worker queue snapshot when a queue is attached, or an honest Idle reading when this process does not own the queue. Read-only.',
    inputSchema: {
      type: 'object',
      properties: {}
    },
    annotations: READ_ONLY_ANNOTATIONS
  },
  {
    name: 'video.acceptance.check',
    title: 'Check Acceptance',
    description:
      'Evaluates dual-track Acceptance (machine Gates and human review signoffs) for an Episode. Defaults to dryRun: true without writing storage; pass dryRun: false to record the verdict in plugin storage.',
    inputSchema: {
      type: 'object',
      properties: {
        slug: { type: 'string', description: 'Episode kebab-case slug.' },
        deliveryVersion: { type: 'string', description: 'Optional Delivery version (e.g. v1) to check presence.' },
        gates: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional Gate ids (e.g. A1, A2) to filter in the returned report.'
        },
        dryRun: dryRunSchema('record the Acceptance verdict in plugin storage')
      },
      required: ['slug']
    },
    annotations: DESTRUCTIVE_ANNOTATIONS
  },
  {
    name: 'video.review.pull',
    title: 'Pull Review Notes',
    description:
      'Reads the Episode review folder and returns Notes sorted ascending by id, with optional since and status filters. Read-only.',
    inputSchema: {
      type: 'object',
      properties: {
        slug: { type: 'string', description: 'Episode kebab-case slug.' },
        since: { type: 'string', description: 'Return only Notes whose id sorts strictly after this id.' },
        status: { type: 'string', description: 'Return only Notes matching this status.' }
      },
      required: ['slug']
    },
    annotations: READ_ONLY_ANNOTATIONS
  },
  {
    name: 'video.review.claim',
    title: 'Claim Review Notes',
    description:
      'Marks matching Notes in review/state.json as claimed (optionally setting owner) while preserving all other fields. Defaults to dryRun: true and leaves state.json untouched until dryRun: false.',
    inputSchema: {
      type: 'object',
      properties: {
        slug: { type: 'string', description: 'Episode kebab-case slug.' },
        noteIds: {
          type: 'array',
          items: { type: 'string' },
          description: 'Non-empty list of Note ids to claim.'
        },
        owner: { type: 'string', description: 'Optional owner label to attach to claimed Notes.' },
        dryRun: dryRunSchema('write claimed statuses into review/state.json')
      },
      required: ['slug', 'noteIds']
    },
    annotations: DESTRUCTIVE_ANNOTATIONS
  },
  {
    name: 'video.review.reply',
    title: 'Reply to Review Note',
    description:
      'Appends one JSONL reply entry to review/queue.jsonl for a Note. Defaults to dryRun: true and writes nothing until dryRun: false.',
    inputSchema: {
      type: 'object',
      properties: {
        slug: { type: 'string', description: 'Episode kebab-case slug.' },
        noteId: { type: 'string', description: 'Target Note identifier.' },
        text: { type: 'string', description: 'Non-empty reply text.' },
        owner: { type: 'string', description: 'Optional author/owner label for the reply.' },
        dryRun: dryRunSchema('append the reply line to review/queue.jsonl')
      },
      required: ['slug', 'noteId', 'text']
    },
    annotations: DESTRUCTIVE_ANNOTATIONS
  },
  {
    name: 'video.review.rerender',
    title: 'Plan or Record Review Rerender',
    description:
      'Computes the affected Shot slice for requested Shots and Notes without ever writing Review Desk files (ADR-0010); actual rerendering is performed by the render Stage. Defaults to dryRun: true; dryRun: false records the request in plugin storage only.',
    inputSchema: {
      type: 'object',
      properties: {
        slug: { type: 'string', description: 'Episode kebab-case slug.' },
        shots: {
          type: 'array',
          items: { type: 'string' },
          description: 'Non-empty list of Shot ids requested for rerender.'
        },
        noteIds: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional list of Note ids scoping the rerender calculation.'
        },
        neighbors: {
          description: 'Optional neighbor expansion radius (boolean for 1, or non-negative integer).',
          oneOf: [{ type: 'boolean' }, { type: 'integer' }]
        },
        dryRun: dryRunSchema('record the rerender request in plugin storage')
      },
      required: ['slug', 'shots']
    },
    annotations: DESTRUCTIVE_ANNOTATIONS
  },
  {
    name: 'video.delivery.publish',
    title: 'Publish Delivery',
    description:
      'Publishes an immutable Delivery snapshot under deliveries/<as>/. The version `as` ("vN") is strictly required and never auto-incremented; Dry Run is the default (dryRun: true) and creates no folder until dryRun: false.',
    inputSchema: {
      type: 'object',
      properties: {
        slug: { type: 'string', description: 'Episode kebab-case slug.' },
        as: { type: 'string', description: 'Explicit Delivery version formatted as "vN" (e.g. v1, v2).' },
        dryRun: dryRunSchema('create deliveries/<as>/ and copy Delivery artifacts')
      },
      required: ['slug', 'as']
    },
    annotations: DESTRUCTIVE_ANNOTATIONS
  },
  {
    name: 'video.hygiene.plan',
    title: 'Plan Hygiene Cleanup',
    description:
      'Plans rebuildable cache cleanup Jobs for an Episode without deleting any files. Read-only.',
    inputSchema: {
      type: 'object',
      properties: {
        slug: { type: 'string', description: 'Episode kebab-case slug.' }
      },
      required: ['slug']
    },
    annotations: READ_ONLY_ANNOTATIONS
  },
  {
    name: 'video.hygiene.clean',
    title: 'Clean Hygiene Targets',
    description:
      'Removes selected rebuildable cache classes (frame-caches, delivery-tmp, review-tmp) while refusing protected paths. Defaults to dryRun: true and deletes nothing until dryRun: false.',
    inputSchema: {
      type: 'object',
      properties: {
        slug: { type: 'string', description: 'Episode kebab-case slug.' },
        targets: {
          type: 'array',
          items: { type: 'string' },
          description: 'Non-empty list of cleanup class names or relative cache paths.'
        },
        dryRun: dryRunSchema('delete the matched cache targets')
      },
      required: ['slug', 'targets']
    },
    annotations: DESTRUCTIVE_ANNOTATIONS
  },
  {
    name: 'video.preset.list',
    title: 'List Presets',
    description:
      'Lists Preset folders discovered under pluginDir/presets/, or reports when no presets/ registry ships in this build. Read-only.',
    inputSchema: {
      type: 'object',
      properties: {}
    },
    annotations: READ_ONLY_ANNOTATIONS
  },
  {
    name: 'video.preset.validate',
    title: 'Validate Preset',
    description:
      'Validates a Preset folder preset.json against schema and Port rules without installing or writing anything. Trust boundary (Spec §4.4.3): installing a Preset trusts its author because providers choose commands and gates set thresholds.',
    inputSchema: {
      type: 'object',
      properties: {
        dir: { type: 'string', description: 'Path to the Preset directory containing preset.json.' }
      },
      required: ['dir']
    },
    annotations: READ_ONLY_ANNOTATIONS
  }
]

export function listTools(): ToolDefinition[] {
  return [...MCP_TOOLS]
}

export const MCP_RESOURCES: readonly ResourceDefinition[] = [
  {
    uri: 'video://episode/<slug>/descriptor',
    name: 'episode-descriptor',
    title: 'Episode Descriptor',
    description: 'Reads the canonical JSON descriptor for an Episode by slug.',
    mimeType: 'application/json'
  },
  {
    uri: 'video://episode/<slug>/status',
    name: 'episode-status',
    title: 'Episode Stage Status',
    description: 'Reads the nine-Stage status table and summary state for an Episode by slug.',
    mimeType: 'application/json'
  },
  {
    uri: 'video://episode/<slug>/notes',
    name: 'episode-notes',
    title: 'Episode Review Notes',
    description: 'Reads Review Desk Notes sorted ascending by id for an Episode by slug.',
    mimeType: 'application/json'
  },
  {
    uri: 'video://episode/<slug>/acceptance',
    name: 'episode-acceptance',
    title: 'Episode Acceptance Report',
    description: 'Reads the dual-track Acceptance evaluation for an Episode by slug.',
    mimeType: 'application/json'
  },
  {
    uri: 'video://guide/workflow',
    name: 'workflow-guide',
    title: 'Video Studio Workflow Guide',
    description: 'Explains Stage order, seven states, dryRun discipline, red lines, unblocking, and Preset trust boundaries.',
    mimeType: 'text/markdown'
  }
]

export function listResources(): ResourceDefinition[] {
  return [...MCP_RESOURCES]
}

const WORKFLOW_GUIDE = `# Video Studio 工作流指南

## Stage 顺序

九个 Stage 按固定流水线顺序执行：

1. \`script\` → 2. \`voice\` → 3. \`lip-sync\` → 4. \`render\` → 5. \`mix\` → 6. \`qa\` → 7. \`review\` → 8. \`delivery\` → 9. \`hygiene\`

Stage 名进描述符、是契约；Port 名是内核契约，换 Provider 不改 Stage 名。

## 七态含义

- \`pending\`：尚未运行，等待计划与启动。
- \`running\`：已有 Runner 句柄在跑，不能重复并发启动同一 Stage。
- \`succeeded\`：当前指纹下运行成功，产物与哈希已记录。
- \`failed\`：有错要修，记录错误类型与原因；若是中断残留（\`interrupted\`），必须先由人核实再重跑。
- \`blocked\`：等人，不存在需要修的错，必须声明 \`reason\` 与机器可读的 \`unblockedBy\`。
- \`stale\`：曾成功、上游指纹变了、保留 \`lastGoodRunId\`，提示既有产物不再对应最新输入。
- \`skipped\`：经人显式跳过，记录 \`skipReason\`。

## dryRun 约定

- 所有破坏性工具默认 \`dryRun: true\`，只做纯计算、计划与报告，绝不改写磁盘或外部状态。
- 只有显式传入 \`dryRun: false\` 才会真正写文件、起 Job 或记录验收结论。
- \`video.stage.cancel\` 是唯一例外：执行即取消，没有 \`dryRun\` 参数。
- \`video.delivery.publish\` 的 \`as\` 参数必填（格式 \`vN\`），绝不自动递增版本号。

## 红线清单

- 本插件永不强行终止外部进程，也绝不静默切换监听端口。
- 凭证登录与付费操作一律不代办，只能把 Stage 置为 \`blocked\` 并升级给人处理。
- 永不改写或覆盖 \`deliveries/vN\` 下的既有交付快照。
- 永不 import 外部引擎内部实现，只通过其公开命令行契约调用。

**这是网，不是沙箱** —— hooks 与门禁只拦已知形状，仍要自己判断每个命令。

## 如何解除 blocked

- \`blocked.reason\` 只取四个闭集值：\`human-review\`、\`owner-credential\`、\`quota\`、\`external-approval\`。
- \`unblockedBy\` 必须是机器可读谓词（例如 \`acceptance.approved\`、\`gate:lufs>=-14.5\`、\`quota.resets_at<now\`），不能是自由文本。
- 人完成对应审批、登录或配额恢复后，使用 \`video.stage.run\` 重跑（先用默认 \`dryRun: true\` 查看计划，再传 \`dryRun: false\` 执行）。

## Preset 信任边界

Preset 表面上是数据，但它的 \`providers\` 决定调用哪些命令行、\`gates/\` 决定验收阈值。安装一个 Preset 等价于信任它的作者；本插件不做签名、不做沙箱、不做权限隔离。\`video.preset.validate\` 只做只读校验，绝不安装或写入任何文件。
`

function nowIso(context: ToolContext): string {
  return (context.now?.() ?? new Date()).toISOString()
}

function isFilled(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== ''
}

function asObject(value: unknown): Record<string, unknown> | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  return value as Record<string, unknown>
}

function compareStrings(left: string, right: string): number {
  if (left < right) return -1
  if (left > right) return 1
  return 0
}

function refusal(code: string, message: string): ToolAnswer {
  return { ok: false, error: { code, message } }
}

/** Casts a plain JSON-serializable tool payload into the `ToolAnswer` envelope. */
function okAnswer(fields: Record<string, unknown>): ToolAnswer {
  return { ok: true, ...(fields as Record<string, JsonValue | undefined>) }
}

/** Destructive tools default to Dry Run unless the caller passes explicit `dryRun: false`. */
function dryRunOf(args: Record<string, unknown>): boolean {
  return args.dryRun === false ? false : true
}

function memoryStorage(): ToolStorage {
  const store = new Map<string, JsonValue>()
  return {
    async get(key) {
      return store.get(key) ?? null
    },
    async set(key, value) {
      store.set(key, value)
    }
  }
}

function storageOf(context: ToolContext): ToolStorage {
  return context.storage ?? memoryStorage()
}

function isStageName(value: unknown): value is StageName {
  return typeof value === 'string' && (STAGE_ORDER as readonly string[]).includes(value)
}

function stringArrayOrUndefined(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined
  const items: string[] = []
  for (const entry of value) {
    if (!isFilled(entry)) return undefined
    items.push(entry.trim())
  }
  return items
}

function trimSlash(path: string): string {
  return path.replace(/\/+$/, '')
}

/**
 * Summarizes nine Stage rows into one Episode state in priority order:
 * failed > blocked > running > stale > pending > succeeded.
 */
function summarizeStages(stages: readonly StageRow[]): string {
  const states = new Set(stages.map((row) => row.state.state))
  if (states.has('failed')) return 'failed'
  if (states.has('blocked')) return 'blocked'
  if (states.has('running')) return 'running'
  if (states.has('stale')) return 'stale'
  if (states.has('pending') || stages.length === 0) return 'pending'
  return 'succeeded'
}

/** Resolves the projects root from the remembered index first, falling back to `context.root`. */
async function resolveRoot(context: ToolContext): Promise<{
  base: string | null
  indexed: Awaited<ReturnType<typeof listIndex>>
}> {
  const storage = storageOf(context)
  const indexed = await listIndex(storage)
  const indexedRoot = indexed.ok && indexed.index !== null ? indexed.index.root : null
  const base = indexedRoot ?? (isFilled(context.root) ? context.root.trim() : null)
  return { base, indexed }
}

/**
 * Resolves an Episode slug to its directory on disk and confirms its descriptor is readable.
 * Keeping this seam in one place guarantees every tool reports `root-unknown` and `episode-unknown`
 * consistently.
 */
async function episodeDirOf(
  slug: unknown,
  context: ToolContext
): Promise<{ ok: true; dir: string; base: string; slug: string } | { ok: false; error: { code: string; message: string } }> {
  if (!isFilled(slug)) {
    return { ok: false, error: { code: 'request-invalid', message: 'slug must be a non-empty string.' } }
  }
  const cleanSlug = slug.trim()
  const { base } = await resolveRoot(context)
  if (base === null) {
    return {
      ok: false,
      error: {
        code: 'root-unknown',
        message: 'No projects root is known: run an index scan on a projects folder or set ORCA_VIDEO_STUDIO_ROOT.'
      }
    }
  }
  const dir = resolve(base, cleanSlug)
  const read = readEpisode(dir)
  if (!read.ok) {
    return {
      ok: false,
      error: {
        code: 'episode-unknown',
        message: `Episode ${cleanSlug} could not be read at ${dir}: ${read.error.message}`
      }
    }
  }
  return { ok: true, dir, base, slug: cleanSlug }
}

function reviewFolderOf(dir: string): string {
  const read = readEpisode(dir)
  if (!read.ok) return 'review'
  const paths = asObject(read.descriptor.paths)
  return paths !== null && isFilled(paths.review) ? trimSlash(paths.review.trim()) : 'review'
}

function settingsOf(dir: string): Record<string, unknown> {
  const read = readEpisode(dir)
  if (!read.ok) return {}
  return asObject(read.descriptor.settings) ?? {}
}

/**
 * Pure Stage + Port planning helper shared by `video.stage.plan` and `video.stage.run` (Dry Run)
 * so both tools report identical jobs, gates, state, and missing-input diagnostics.
 */
async function planStageWithPort(
  dir: string,
  stage: StageName,
  force: boolean
): Promise<{
  stage: StageName
  state: string
  fingerprint?: string
  plan: ReturnType<typeof stagePlan>
  jobs: unknown[]
  gates: unknown[]
  inputs?: { ok: false; error: { code: string; message: string } }
}> {
  const plan = stagePlan(dir, { stage, force })
  const state = plan.ok ? plan.state : 'needs-input'
  const fingerprint = plan.ok ? plan.fingerprint : undefined
  const port = PORT_OF_STAGE[stage]

  if (port !== null) {
    const portPlan = await planPort({ dir, port })
    if (portPlan.ok) {
      return {
        stage,
        state,
        ...(fingerprint !== undefined ? { fingerprint } : {}),
        plan,
        jobs: portPlan.jobs,
        gates: portPlan.gates
      }
    }
    return {
      stage,
      state,
      ...(fingerprint !== undefined ? { fingerprint } : {}),
      plan,
      jobs: [],
      gates: [],
      inputs: { ok: false, error: portPlan.error }
    }
  }

  const gpuPlan = await planAvatarGpu({ dir, settings: settingsOf(dir) })
  if (gpuPlan.ok) {
    return {
      stage,
      state,
      ...(fingerprint !== undefined ? { fingerprint } : {}),
      plan,
      jobs: gpuPlan.jobs,
      gates: gpuPlan.gates
    }
  }
  return {
    stage,
    state,
    ...(fingerprint !== undefined ? { fingerprint } : {}),
    plan,
    jobs: [],
    gates: [],
    inputs: { ok: false, error: gpuPlan.error }
  }
}

/**
 * Records a Stage Run once a Job has answered: `stageRun` marks the row `running` (and demotes the
 * downstream rows it no longer supports), then `stageFinish` writes what the run came to. Three
 * tools share this — `video.stage.run`, `video.delivery.publish`, `video.hygiene.clean` — because a
 * side effect that leaves the Stage table saying `pending` is a lie the console would draw.
 */
function recordStageOutcome(
  dir: string,
  stage: StageName,
  force: boolean,
  runnerId: string | undefined,
  result: Parameters<typeof stageFinish>[1]['result']
):
  | { ok: true; kind: 'noop'; fingerprint: string; runId: string }
  | { ok: true; kind: 'ran'; state: string; stageRunId: string }
  | { ok: false; error: { code: string; message: string } } {
  const started = stageRun(dir, runnerId === undefined ? { stage, force } : { stage, force, runnerId })
  if (!started.ok) return { ok: false, error: started.error }
  if (started.state === 'noop') {
    return { ok: true, kind: 'noop', fingerprint: started.fingerprint, runId: started.runId }
  }
  const finished = stageFinish(dir, { stage, stageRunId: started.stageRunId, result })
  return {
    ok: true,
    kind: 'ran',
    state: finished.ok ? finished.state.state : started.state,
    stageRunId: started.stageRunId
  }
}

async function toolEpisodeList(args: Record<string, unknown>, context: ToolContext): Promise<ToolAnswer> {
  const storage = storageOf(context)
  const { base, indexed } = await resolveRoot(context)
  let index = indexed.ok ? indexed.index : null
  if (index === null && base !== null) {
    const scanned = await scanIndex(storage, base)
    if (scanned.ok) index = scanned.index
  }
  if (index === null) {
    return okAnswer({ episodes: [], total: 0 })
  }

  const filter = asObject(args.filter)
  const filterPresetId = filter !== null && isFilled(filter.presetId) ? filter.presetId.trim() : null
  const filterState = filter !== null && isFilled(filter.state) ? filter.state.trim() : null
  const filterAdopted = filter !== null && typeof filter.adopted === 'boolean' ? filter.adopted : null

  const rawLimit = typeof args.limit === 'number' && Number.isFinite(args.limit) ? Math.floor(args.limit) : 20
  const limit = Math.max(1, Math.min(100, rawLimit))

  const rows: Array<{
    slug: string
    title: string
    dir: string
    preset: { id: string; version: string }
    state: string
    adopted: boolean
  }> = []

  for (const entry of index.entries) {
    if (entry.kind !== 'episode') continue
    const dir = resolve(index.root, entry.slug)
    const read = readEpisode(dir)
    if (!read.ok) continue
    const status = stageStatus(dir)
    const presetObj = asObject(read.descriptor.preset)
    const preset = {
      id: presetObj !== null && isFilled(presetObj.id) ? presetObj.id.trim() : 'unknown',
      version: presetObj !== null && isFilled(presetObj.version) ? presetObj.version.trim() : '0.0.0'
    }
    const state = status.ok ? summarizeStages(status.stages) : 'pending'
    const adopted = asObject(read.descriptor.adoptedFrom) !== null

    if (filterPresetId !== null && preset.id !== filterPresetId) continue
    if (filterState !== null && state !== filterState) continue
    if (filterAdopted !== null && adopted !== filterAdopted) continue

    rows.push({
      slug: isFilled(read.descriptor.slug) ? read.descriptor.slug.trim() : entry.slug,
      title: isFilled(read.descriptor.title) ? read.descriptor.title.trim() : entry.slug,
      dir,
      preset,
      state,
      adopted
    })
  }

  return okAnswer({
    episodes: rows.slice(0, limit),
    total: rows.length
  })
}

async function toolEpisodeGet(args: Record<string, unknown>, context: ToolContext): Promise<ToolAnswer> {
  const located = await episodeDirOf(args.slug, context)
  if (!located.ok) return located
  const read = readEpisode(located.dir)
  if (!read.ok) return refusal('episode-unknown', read.error.message)
  const status = stageStatus(located.dir)
  if (!status.ok) return refusal(status.error.code, status.error.message)
  return okAnswer({
    file: read.file,
    deprecated: read.deprecated,
    descriptor: read.descriptor,
    notices: read.notices,
    sha256: read.sha256,
    stages: status.stages,
    state: summarizeStages(status.stages)
  })
}

async function toolEpisodeCreate(args: Record<string, unknown>): Promise<ToolAnswer> {
  if (!isFilled(args.title)) {
    return refusal('request-invalid', 'title must be a non-empty string.')
  }
  if (!isFilled(args.presetId) || !KEBAB_CASE.test(args.presetId.trim())) {
    return refusal('request-invalid', 'presetId must be a non-empty kebab-case string.')
  }
  if (!isFilled(args.dir)) {
    return refusal('request-invalid', 'dir must be a non-empty directory path.')
  }

  const dir = resolve(args.dir.trim())
  const slug = isFilled(args.slug) ? args.slug.trim() : basename(dir)
  if (!KEBAB_CASE.test(slug)) {
    return refusal('request-invalid', `slug must be kebab-case, received: ${slug}`)
  }

  const stages: JsonObject = {}
  for (const name of STAGE_ORDER) stages[name] = { state: 'pending' }

  const descriptor: JsonObject = {
    schemaVersion: 1,
    slug,
    title: args.title.trim(),
    preset: { id: args.presetId.trim(), version: '0.0.0' },
    paths: { script: 'script.md', shots: 'shots.json', deliveries: 'deliveries' },
    stages,
    settings: {}
  }

  if (dryRunOf(args)) {
    return okAnswer({ dryRun: true, dir, descriptor })
  }

  try {
    mkdirSync(dir, { recursive: true })
  } catch (error) {
    return refusal('descriptor-refused', `Could not create directory ${dir}: ${String(error)}`)
  }
  const written = writeEpisode(dir, descriptor)
  if (!written.ok) return refusal('descriptor-refused', written.error.message)

  return okAnswer({
    dryRun: false,
    dir,
    file: written.file,
    created: written.created
  })
}

async function toolEpisodeAdopt(args: Record<string, unknown>): Promise<ToolAnswer> {
  if (!isFilled(args.slug)) {
    return refusal('request-invalid', 'slug must be a non-empty string.')
  }
  if (!isFilled(args.sourceDir)) {
    return refusal('request-invalid', 'sourceDir must be a non-empty folder path.')
  }

  const slug = args.slug.trim()
  const sourceDir = resolve(args.sourceDir.trim())

  if (dryRunOf(args)) {
    return okAnswer({ dryRun: true, sourceDir, slug })
  }

  const read = readEpisode(sourceDir)
  const presetObj = read.ok ? asObject(read.descriptor.preset) : null
  if (presetObj === null || !isFilled(presetObj.id) || !isFilled(presetObj.version)) {
    return refusal(
      'preset-required',
      'name the Preset first: adopt binds the Preset the folder already declares, and this build ships no built-in Preset (Spec §4.4.5).'
    )
  }

  const answer = adoptEpisode({
    dir: sourceDir,
    preset: { id: presetObj.id.trim(), version: presetObj.version.trim() },
    slug
  })
  if (!answer.ok) return refusal(answer.error.code, answer.error.message)

  return okAnswer({ ...answer, dryRun: false })
}

async function toolEpisodeMigrate(args: Record<string, unknown>, context: ToolContext): Promise<ToolAnswer> {
  const located = await episodeDirOf(args.slug, context)
  if (!located.ok) return located

  if (dryRunOf(args)) {
    const read = readEpisode(located.dir)
    if (!read.ok) return refusal('episode-unknown', read.error.message)
    const wouldMigrate = read.notices.some(
      (notice) => notice.code === 'deprecated-extension' || notice.code === 'alias-present'
    )
    return okAnswer({ dryRun: true, wouldMigrate })
  }

  const answer = migrateEpisode(located.dir)
  if (!answer.ok) return refusal(answer.error.code, answer.error.message)
  return okAnswer({ ...answer, dryRun: false })
}

async function toolStageStatus(args: Record<string, unknown>, context: ToolContext): Promise<ToolAnswer> {
  const located = await episodeDirOf(args.slug, context)
  if (!located.ok) return located

  let filterStage: StageName | null = null
  if (args.stage !== undefined) {
    if (!isStageName(args.stage)) {
      return refusal('stage-unknown', `${String(args.stage)} is not one of the nine Stages.`)
    }
    filterStage = args.stage
  }

  const status = stageStatus(located.dir)
  if (!status.ok) return refusal(status.error.code, status.error.message)

  const stages = filterStage === null ? status.stages : status.stages.filter((row) => row.name === filterStage)
  return okAnswer({
    slug: status.slug,
    preset: status.preset,
    stages,
    state: summarizeStages(status.stages)
  })
}

async function toolStagePlan(args: Record<string, unknown>, context: ToolContext): Promise<ToolAnswer> {
  if (!isStageName(args.stage)) {
    return refusal('stage-unknown', `${String(args.stage)} is not one of the nine Stages.`)
  }
  const located = await episodeDirOf(args.slug, context)
  if (!located.ok) return located

  const planned = await planStageWithPort(located.dir, args.stage, args.force === true)
  return okAnswer(planned)
}

async function toolStageRun(args: Record<string, unknown>, context: ToolContext): Promise<ToolAnswer> {
  if (!isStageName(args.stage)) {
    return refusal('stage-unknown', `${String(args.stage)} is not one of the nine Stages.`)
  }
  const located = await episodeDirOf(args.slug, context)
  if (!located.ok) return located

  const stage = args.stage
  const force = args.force === true

  if (dryRunOf(args)) {
    const planned = await planStageWithPort(located.dir, stage, force)
    return okAnswer({ dryRun: true, ...planned })
  }

  const plan = stagePlan(located.dir, { stage, force })
  if (!plan.ok) return refusal(plan.error.code, plan.error.message)
  if (plan.state === 'noop') {
    return okAnswer({
      dryRun: false,
      state: 'noop',
      fingerprint: plan.fingerprint,
      runId: plan.runId
    })
  }

  const jobIds = stringArrayOrUndefined(args.jobIds)
  const port = PORT_OF_STAGE[stage]

  let job: unknown
  let handle: { runnerId: string; command: string }
  let command: string
  let result: Parameters<typeof stageFinish>[1]['result']

  if (port !== null) {
    const run = await runPort({
      dir: located.dir,
      port,
      fingerprint: plan.fingerprint,
      jobId: jobIds?.[0],
      force
    })
    if (!run.ok) return refusal(run.error.code, run.error.message)
    job = run.job
    handle = run.handle
    command = run.command
    result = run.result
  } else {
    const planned = await planAvatarGpu({ dir: located.dir, settings: settingsOf(located.dir) })
    if (!planned.ok) return refusal(planned.error.code, planned.error.message)
    const selected =
      jobIds !== undefined && jobIds.length > 0
        ? planned.jobs.find((candidate) => jobIds.includes(candidate.id))
        : planned.jobs[0]
    if (selected === undefined) {
      return refusal('no-jobs', 'avatar-gpu planned no matching Job to run.')
    }
    const run = await runAvatarGpu({
      job: selected,
      fingerprint: plan.fingerprint,
      dryRun: false
    })
    if (!run.ok) return refusal(run.error.code, run.error.message)
    job = run.job
    handle = run.handle
    command = run.handle.command
    result = run.result
  }

  const recorded = recordStageOutcome(located.dir, stage, force, handle.runnerId, result)
  if (!recorded.ok) return refusal(recorded.error.code, recorded.error.message)
  if (recorded.kind === 'noop') {
    return okAnswer({
      dryRun: false,
      state: 'noop',
      fingerprint: recorded.fingerprint,
      runId: recorded.runId
    })
  }

  return okAnswer({
    dryRun: false,
    stage,
    job,
    handle,
    command,
    result,
    stageRunId: recorded.stageRunId,
    state: recorded.state
  })
}

async function toolStageCancel(args: Record<string, unknown>, context: ToolContext): Promise<ToolAnswer> {
  if (!isStageName(args.stage)) {
    return refusal('stage-unknown', `${String(args.stage)} is not one of the nine Stages.`)
  }
  const located = await episodeDirOf(args.slug, context)
  if (!located.ok) return located

  const status = stageStatus(located.dir)
  if (!status.ok) return refusal(status.error.code, status.error.message)

  const row = status.stages.find((entry) => entry.name === args.stage)
  if (row === undefined || row.state.state !== 'running') {
    return okAnswer({ state: 'nothing-to-cancel' })
  }
  if (row.state.runnerId === undefined) {
    return okAnswer({
      state: 'nothing-to-cancel',
      note: 'Stage is marked running without a runnerId handle, so there is no owned process to cancel.'
    })
  }

  await cancelRunner({
    runnerId: row.state.runnerId,
    tier: 'inline',
    command: '',
    outputs: [],
    cwd: located.dir,
    startedAt: row.state.startedAt
  })
  return okAnswer({ state: 'cancelled', runnerId: row.state.runnerId })
}

async function toolQueueStatus(context: ToolContext): Promise<ToolAnswer> {
  if (context.queue !== undefined && context.queue !== null) {
    const snapshot = await context.queue.get()
    const record = asObject(snapshot)
    if (record !== null) return okAnswer(record)
    return okAnswer({ snapshot })
  }
  return okAnswer({
    ports: [],
    jobs: [],
    reading: {
      text: 'Video Studio · Idle',
      tone: 'neutral',
      tooltip: 'no queue in this process: the worker owns it'
    }
  })
}

async function toolAcceptanceCheck(args: Record<string, unknown>, context: ToolContext): Promise<ToolAnswer> {
  const located = await episodeDirOf(args.slug, context)
  if (!located.ok) return located

  const storage = storageOf(context)
  const dryRun = dryRunOf(args)
  const answer = dryRun ? await readAcceptance(located.dir, storage) : await recordAcceptance(located.dir, storage)
  if (!answer.ok) return refusal(answer.error.code, answer.error.message)

  const gateFilter = stringArrayOrUndefined(args.gates)
  const report =
    gateFilter !== undefined
      ? { ...answer.report, gates: answer.report.gates.filter((gate) => gateFilter.includes(gate.id)) }
      : answer.report

  const deliveryVersion = isFilled(args.deliveryVersion) ? args.deliveryVersion.trim() : null
  const delivery =
    deliveryVersion !== null
      ? { version: deliveryVersion, present: existsSync(join(located.dir, 'deliveries', deliveryVersion)) }
      : undefined

  return okAnswer({
    ...answer,
    dryRun,
    report,
    ...(delivery !== undefined ? { delivery } : {})
  })
}

async function toolReviewPull(args: Record<string, unknown>, context: ToolContext): Promise<ToolAnswer> {
  const located = await episodeDirOf(args.slug, context)
  if (!located.ok) return located

  const reviewFolder = reviewFolderOf(located.dir)
  const picture = readReviewFolder({ root: located.dir, reviewFolder })
  if (!picture.ok) return refusal(picture.error.code, picture.error.message)

  let notes = [...(picture.state?.notes ?? [])].sort((left, right) => compareStrings(left.id, right.id))
  if (isFilled(args.since)) {
    const since = args.since.trim()
    notes = notes.filter((note) => compareStrings(note.id, since) > 0)
  }
  if (isFilled(args.status)) {
    const wantedStatus = args.status.trim()
    notes = notes.filter((note) => note.status === wantedStatus)
  }

  return okAnswer({
    slug: located.slug,
    notes,
    queue: picture.queue,
    noteDirs: picture.noteDirs,
    warnings: picture.warnings
  })
}

async function toolReviewClaim(args: Record<string, unknown>, context: ToolContext): Promise<ToolAnswer> {
  const located = await episodeDirOf(args.slug, context)
  if (!located.ok) return located

  const noteIds = stringArrayOrUndefined(args.noteIds)
  if (noteIds === undefined || noteIds.length === 0) {
    return refusal('request-invalid', 'noteIds must be a non-empty array of non-empty strings.')
  }

  const reviewFolder = reviewFolderOf(located.dir)
  const statePath = join(located.dir, reviewFolder, 'state.json')
  if (!existsSync(statePath)) {
    return refusal('review-unreadable', `${statePath} does not exist.`)
  }

  let originalText: string
  let parsed: unknown
  try {
    originalText = readFileSync(statePath, 'utf8')
    parsed = JSON.parse(originalText)
  } catch {
    return refusal('review-unreadable', `${statePath} could not be parsed as JSON.`)
  }

  const stateObj = asObject(parsed)
  if (stateObj === null || !Array.isArray(stateObj.notes)) {
    return refusal('review-unreadable', `${statePath} must be an object containing a notes array.`)
  }

  if (dryRunOf(args)) {
    return okAnswer({ dryRun: true, claimed: noteIds, skipped: [] })
  }

  const wanted = new Set(noteIds)
  const owner = isFilled(args.owner) ? args.owner.trim() : undefined
  const claimedSet = new Set<string>()

  const nextNotes = stateObj.notes.map((entry) => {
    const row = asObject(entry)
    if (row === null || typeof row.id !== 'string' || !wanted.has(row.id)) return entry
    claimedSet.add(row.id)
    return owner !== undefined ? { ...row, status: 'claimed', owner } : { ...row, status: 'claimed' }
  })

  const nextState = { ...stateObj, notes: nextNotes }
  const nextText = `${JSON.stringify(nextState, null, 2)}\n`
  // Only write when the serialized text actually changed so repeated claims stay idempotent.
  if (nextText !== originalText) {
    writeFileSync(statePath, nextText)
  }

  const claimed = noteIds.filter((id) => claimedSet.has(id))
  const skipped = noteIds.filter((id) => !claimedSet.has(id))
  return okAnswer({ dryRun: false, claimed, skipped })
}

async function toolReviewReply(args: Record<string, unknown>, context: ToolContext): Promise<ToolAnswer> {
  const located = await episodeDirOf(args.slug, context)
  if (!located.ok) return located

  if (!isFilled(args.noteId)) {
    return refusal('request-invalid', 'noteId must be a non-empty string.')
  }
  if (!isFilled(args.text)) {
    return refusal('request-invalid', 'text must be a non-empty string.')
  }

  const noteId = args.noteId.trim()
  const text = args.text.trim()
  if (dryRunOf(args)) {
    return okAnswer({ dryRun: true, noteId, text })
  }

  const reviewFolder = reviewFolderOf(located.dir)
  const reviewDir = join(located.dir, reviewFolder)
  const queuePath = join(reviewDir, 'queue.jsonl')
  const existing = existsSync(queuePath) ? readFileSync(queuePath, 'utf8') : ''

  const prefix = `${noteId}-reply-`
  let existingCount = 0
  for (const line of existing.split(/\r?\n/)) {
    if (line.trim() === '') continue
    try {
      const parsed = asObject(JSON.parse(line))
      if (parsed !== null && typeof parsed.id === 'string' && parsed.id.startsWith(prefix)) {
        existingCount += 1
      }
    } catch {
      // Malformed lines in queue.jsonl belong to the Review Desk; count only readable replies.
    }
  }

  const id = `${prefix}${String(existingCount + 1)}`
  const entry: Record<string, JsonValue> = {
    id,
    note: noteId,
    text,
    at: nowIso(context)
  }
  if (isFilled(args.owner)) entry.owner = args.owner.trim()

  mkdirSync(reviewDir, { recursive: true })
  const separator = existing !== '' && !existing.endsWith('\n') ? '\n' : ''
  writeFileSync(queuePath, `${existing}${separator}${JSON.stringify(entry)}\n`)
  return okAnswer({ dryRun: false, id, noteId })
}

async function toolReviewRerender(args: Record<string, unknown>, context: ToolContext): Promise<ToolAnswer> {
  const located = await episodeDirOf(args.slug, context)
  if (!located.ok) return located

  const shots = stringArrayOrUndefined(args.shots)
  if (shots === undefined || shots.length === 0) {
    return refusal('request-invalid', 'shots must be a non-empty array of Shot ids.')
  }

  const reviewFolder = reviewFolderOf(located.dir)
  const statePath = join(located.dir, reviewFolder, 'state.json')
  if (!existsSync(statePath)) {
    return refusal('review-unreadable', `${statePath} does not exist.`)
  }

  let documentObj: Record<string, unknown> | null = null
  try {
    documentObj = asObject(JSON.parse(readFileSync(statePath, 'utf8')))
  } catch {
    return refusal('review-unreadable', `${statePath} could not be parsed as JSON.`)
  }
  if (documentObj === null) {
    return refusal('review-unreadable', `${statePath} must be a JSON object.`)
  }

  const noteIds = stringArrayOrUndefined(args.noteIds)
  const neighbors =
    typeof args.neighbors === 'boolean' || (typeof args.neighbors === 'number' && Number.isFinite(args.neighbors))
      ? args.neighbors
      : undefined

  const answer = rerenderShots({ root: located.dir, reviewFolder }, documentObj as ReviewDocument, {
    notes: noteIds,
    neighbors
  })
  if (!answer.ok) return refusal(answer.error.code, answer.error.message)

  const requestedSet = new Set(shots)
  const affected = answer.affected.filter((shot) => requestedSet.has(shot))
  const notRequested = answer.affected.filter((shot) => !requestedSet.has(shot))

  const basePayload = {
    affected,
    untouched: answer.untouched,
    notes: answer.notes,
    products: answer.products,
    requested: shots,
    notRequested
  }

  if (dryRunOf(args)) {
    return okAnswer({ dryRun: true, ...basePayload })
  }

  const storage = storageOf(context)
  const stored = asObject(await storage.get('review.rerender')) ?? {}
  const nextRecord: JsonObject = {
    ...(stored as JsonObject),
    [located.slug]: {
      at: nowIso(context),
      shots,
      noteIds: noteIds ?? []
    }
  }
  await storage.set('review.rerender', nextRecord)
  return okAnswer({ dryRun: false, recorded: true, ...basePayload })
}

async function toolDeliveryPublish(args: Record<string, unknown>, context: ToolContext): Promise<ToolAnswer> {
  if (!isFilled(args.as)) {
    return refusal(
      'as-required',
      'a Delivery version is always named: pass as "vN". This plugin never increments a version, because a Delivery is written once and never modified (Spec §4.6.1).'
    )
  }
  const asVersion = args.as.trim()
  if (!DELIVERY_VERSION.test(asVersion)) {
    return refusal('as-invalid', `${asVersion} is not a Delivery version: pass "v1", "v2", … (Spec §4.6.1).`)
  }

  const located = await episodeDirOf(args.slug, context)
  if (!located.ok) return located

  if (dryRunOf(args)) {
    const planned = await planPort({ dir: located.dir, port: 'delivery', version: asVersion })
    if (!planned.ok) return refusal(planned.error.code, planned.error.message)
    return okAnswer({
      dryRun: true,
      as: asVersion,
      jobs: planned.jobs,
      gates: planned.gates
    })
  }

  const plan = stagePlan(located.dir, { stage: 'delivery' })
  if (!plan.ok) return refusal(plan.error.code, plan.error.message)

  const run = await runPort({
    dir: located.dir,
    port: 'delivery',
    version: asVersion,
    fingerprint: plan.fingerprint
  })
  if (!run.ok) return refusal(run.error.code, run.error.message)

  // A publish that did not produce a Delivery changed nothing: answering `ok` would let a caller
  // believe vN exists, and recording a failure over a `succeeded` row is not a move Spec §4.2.1
  // allows (a succeeded Stage only goes stale or running). So the refusal is the answer.
  if (run.result.state !== 'succeeded') {
    if (run.result.state === 'failed') return refusal(run.result.error.kind, run.result.error.message)
    return refusal(
      'delivery-blocked',
      `publishing ${asVersion} is blocked on ${run.result.reason}: ${run.result.unblockedBy}.`
    )
  }

  // `force` because a publish is an explicit act: the same inputs published as v2 are not a noop,
  // and Spec §4.2.1 already allows a `succeeded` Stage to go `running` on a forced rerun.
  const recorded = recordStageOutcome(located.dir, 'delivery', true, run.handle.runnerId, run.result)
  if (!recorded.ok) return refusal(recorded.error.code, recorded.error.message)

  return okAnswer({
    dryRun: false,
    as: asVersion,
    job: run.job,
    result: run.result,
    handle: run.handle,
    command: run.command,
    state: recorded.kind === 'ran' ? recorded.state : 'noop'
  })
}

async function toolHygienePlan(args: Record<string, unknown>, context: ToolContext): Promise<ToolAnswer> {
  const located = await episodeDirOf(args.slug, context)
  if (!located.ok) return located

  const planned = await planPort({ dir: located.dir, port: 'hygiene' })
  if (!planned.ok) return refusal(planned.error.code, planned.error.message)
  return okAnswer({ jobs: planned.jobs, gates: planned.gates })
}

/**
 * Maps the cleanup class names Spec §4.3.2 uses to the cache paths `src/ports.ts` plans a Job for,
 * so `video.hygiene.clean` names its targets the way the Port does and also accepts a path as-is.
 */
function hygieneTargetPaths(dir: string, targets: readonly string[]): Set<string> {
  const read = readEpisode(dir)
  const paths = read.ok ? asObject(read.descriptor.paths) : null
  const deliveries = paths !== null && isFilled(paths.deliveries) ? trimSlash(paths.deliveries.trim()) : 'deliveries'
  const review = paths !== null && isFilled(paths.review) ? trimSlash(paths.review.trim()) : 'review'
  return new Set(
    targets.map((target) => {
      if (target === 'frame-caches') return '.cache'
      if (target === 'delivery-tmp') return `${deliveries}/tmp`
      if (target === 'review-tmp') return `${review}/tmp`
      return target
    })
  )
}

async function toolHygieneClean(args: Record<string, unknown>, context: ToolContext): Promise<ToolAnswer> {
  const located = await episodeDirOf(args.slug, context)
  if (!located.ok) return located

  const targets = stringArrayOrUndefined(args.targets)
  if (targets === undefined || targets.length === 0) {
    return refusal('request-invalid', 'targets must be a non-empty array of cleanup class names or paths.')
  }

  const targetPaths = hygieneTargetPaths(located.dir, targets)

  const planned = await planPort({ dir: located.dir, port: 'hygiene' })
  if (!planned.ok) return refusal(planned.error.code, planned.error.message)

  const matchingJobs = planned.jobs.filter((job) => targetPaths.has(job.args[job.args.length - 1] ?? ''))
  if (dryRunOf(args)) {
    return okAnswer({ dryRun: true, targets, jobs: matchingJobs })
  }

  const plan = stagePlan(located.dir, { stage: 'hygiene' })
  if (!plan.ok) return refusal(plan.error.code, plan.error.message)

  const results: Array<Record<string, unknown>> = []
  for (const job of matchingJobs) {
    const run = await runPort({
      dir: located.dir,
      port: 'hygiene',
      fingerprint: plan.fingerprint,
      jobId: job.id
    })
    if (!run.ok) {
      results.push({ jobId: job.id, ok: false, error: run.error })
    } else {
      results.push({
        jobId: job.id,
        ok: run.result.state !== 'failed',
        result: run.result,
        command: run.command
      })
    }
  }
  const failed = results.find((entry) => entry.ok === false)
  const outcome: Parameters<typeof stageFinish>[1]['result'] =
    failed === undefined
      ? { state: 'succeeded', fingerprint: plan.fingerprint, outputs: [] }
      : {
          state: 'failed',
          error: {
            kind: 'cleanup-failed',
            message: typeof failed.jobId === 'string' ? `cleanup Job ${failed.jobId} failed.` : 'a cleanup Job failed.'
          }
        }
  const recorded = recordStageOutcome(located.dir, 'hygiene', false, undefined, outcome)
  return okAnswer({
    dryRun: false,
    results,
    state: recorded.ok ? (recorded.kind === 'ran' ? recorded.state : 'noop') : 'unknown'
  })
}

async function toolPresetList(context: ToolContext): Promise<ToolAnswer> {
  const base = isFilled(context.pluginDir) ? context.pluginDir.trim() : null
  const presetsDir = base !== null ? join(base, 'presets') : null
  if (presetsDir === null || !existsSync(presetsDir) || !statSync(presetsDir).isDirectory()) {
    return okAnswer({
      presets: [],
      note: 'this build ships no presets/ registry yet (M4); point a Preset at a folder with video.preset.validate to check it.'
    })
  }

  const presets: Array<{ id: string; name: string; version: string; dir: string }> = []
  const skipped: string[] = []
  for (const entry of readdirSync(presetsDir).sort(compareStrings)) {
    const dir = join(presetsDir, entry)
    try {
      if (!statSync(dir).isDirectory()) continue
    } catch {
      continue
    }
    const manifestPath = join(dir, 'preset.json')
    if (!existsSync(manifestPath)) continue
    try {
      const parsed = asObject(JSON.parse(readFileSync(manifestPath, 'utf8')))
      if (parsed === null || !isFilled(parsed.id) || !isFilled(parsed.name) || !isFilled(parsed.version)) {
        skipped.push(entry)
        continue
      }
      presets.push({
        id: parsed.id.trim(),
        name: parsed.name.trim(),
        version: parsed.version.trim(),
        dir
      })
    } catch {
      skipped.push(entry)
    }
  }

  return okAnswer({
    presets,
    ...(skipped.length > 0 ? { skipped } : {})
  })
}

async function toolPresetValidate(args: Record<string, unknown>): Promise<ToolAnswer> {
  if (!isFilled(args.dir)) {
    return refusal('request-invalid', 'dir must be a non-empty Preset folder path.')
  }

  const dir = resolve(args.dir.trim())
  const manifestPath = join(dir, 'preset.json')
  if (!existsSync(manifestPath)) {
    return okAnswer({
      dir,
      valid: false,
      issues: [{ code: 'preset-missing', message: `${manifestPath} does not exist.` }]
    })
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(manifestPath, 'utf8'))
  } catch {
    return okAnswer({
      dir,
      valid: false,
      issues: [{ code: 'preset-invalid-json', message: `${manifestPath} is not valid JSON.` }]
    })
  }

  const manifest = asObject(parsed)
  if (manifest === null) {
    return okAnswer({
      dir,
      valid: false,
      issues: [{ code: 'preset-invalid', message: `${manifestPath} must contain a JSON object.` }]
    })
  }

  const issues: Array<{ code: string; message: string }> = []

  for (const key of Object.keys(manifest).sort(compareStrings)) {
    if (!PRESET_ALLOWED_KEYS.has(key)) {
      issues.push({
        code: 'unknown-key',
        message: `Unknown top-level key "${key}" in preset.json.`
      })
    }
  }

  if (!isFilled(manifest.id) || !KEBAB_CASE.test(manifest.id.trim())) {
    issues.push({
      code: 'invalid-id',
      message: 'preset.id must be a non-empty kebab-case string.'
    })
  }
  if (!isFilled(manifest.name)) {
    issues.push({
      code: 'invalid-name',
      message: 'preset.name must be a non-empty string.'
    })
  }
  if (!isFilled(manifest.version) || !SEMVER_PREFIX.test(manifest.version.trim())) {
    issues.push({
      code: 'invalid-version',
      message: 'preset.version must start with semantic version MAJOR.MINOR.PATCH.'
    })
  }

  const compatible = asObject(manifest.compatible)
  if (
    compatible === null ||
    !isFilled(compatible.plugin) ||
    !Array.isArray(compatible.descriptor) ||
    compatible.descriptor.length === 0 ||
    compatible.descriptor.some((item) => typeof item !== 'number' || !Number.isFinite(item))
  ) {
    issues.push({
      code: 'invalid-compatible',
      message: 'preset.compatible must declare a non-empty plugin range string and a numeric descriptor version list.'
    })
  }

  const providers = asObject(manifest.providers)
  if (providers === null) {
    issues.push({
      code: 'invalid-provider',
      message: 'preset.providers must be an object mapping Port names to Provider definitions.'
    })
  } else {
    for (const [portName, rawProvider] of Object.entries(providers)) {
      if (!ALL_PORT_NAMES.has(portName)) {
        issues.push({
          code: 'invalid-provider',
          message: `providers.${portName} is not one of the nine known kernel Ports.`
        })
        continue
      }
      const provider = asObject(rawProvider)
      if (provider === null || !isFilled(provider.id)) {
        issues.push({
          code: 'invalid-provider',
          message: `providers.${portName}.id must be a non-empty string.`
        })
      }
    }
  }

  return okAnswer({
    dir,
    valid: issues.length === 0,
    issues
  })
}

export async function callTool(
  name: ToolName | string,
  args: Record<string, unknown>,
  context: ToolContext
): Promise<ToolAnswer> {
  const input = asObject(args) ?? {}
  switch (name) {
    case 'video.episode.list':
      return toolEpisodeList(input, context)
    case 'video.episode.get':
      return toolEpisodeGet(input, context)
    case 'video.episode.create':
      return toolEpisodeCreate(input)
    case 'video.episode.adopt':
      return toolEpisodeAdopt(input)
    case 'video.episode.migrate':
      return toolEpisodeMigrate(input, context)
    case 'video.stage.status':
      return toolStageStatus(input, context)
    case 'video.stage.plan':
      return toolStagePlan(input, context)
    case 'video.stage.run':
      return toolStageRun(input, context)
    case 'video.stage.cancel':
      return toolStageCancel(input, context)
    case 'video.queue.status':
      return toolQueueStatus(context)
    case 'video.acceptance.check':
      return toolAcceptanceCheck(input, context)
    case 'video.review.pull':
      return toolReviewPull(input, context)
    case 'video.review.claim':
      return toolReviewClaim(input, context)
    case 'video.review.reply':
      return toolReviewReply(input, context)
    case 'video.review.rerender':
      return toolReviewRerender(input, context)
    case 'video.delivery.publish':
      return toolDeliveryPublish(input, context)
    case 'video.hygiene.plan':
      return toolHygienePlan(input, context)
    case 'video.hygiene.clean':
      return toolHygieneClean(input, context)
    case 'video.preset.list':
      return toolPresetList(context)
    case 'video.preset.validate':
      return toolPresetValidate(input)
    default:
      return refusal('tool-unknown', `${String(name)} is not one of the ${String(TOOL_NAMES.length)} video tools this build ships.`)
  }
}

const EPISODE_RESOURCE_URI = /^video:\/\/episode\/([^/]+)\/(descriptor|status|notes|acceptance)$/

export async function readResource(uri: string, context: ToolContext): Promise<ResourceReadAnswer> {
  if (uri === 'video://guide/workflow') {
    return {
      ok: true,
      uri,
      mimeType: 'text/markdown',
      text: WORKFLOW_GUIDE
    }
  }

  const match = EPISODE_RESOURCE_URI.exec(uri)
  if (match === null) {
    return {
      ok: false,
      error: {
        code: 'resource-unknown',
        message: `${String(uri)} is not a recognized Video Studio resource URI.`
      }
    }
  }

  const slug = match[1]
  const kind = match[2]
  const located = await episodeDirOf(slug, context)
  if (!located.ok) return located

  switch (kind) {
    case 'descriptor': {
      const read = readEpisode(located.dir)
      if (!read.ok) return { ok: false, error: { code: 'episode-unknown', message: read.error.message } }
      return {
        ok: true,
        uri,
        mimeType: 'application/json',
        text: JSON.stringify(read.descriptor, null, 2)
      }
    }
    case 'status': {
      const status = stageStatus(located.dir)
      if (!status.ok) return { ok: false, error: status.error }
      return {
        ok: true,
        uri,
        mimeType: 'application/json',
        text: JSON.stringify(
          {
            slug: status.slug,
            preset: status.preset,
            stages: status.stages,
            state: summarizeStages(status.stages)
          },
          null,
          2
        )
      }
    }
    case 'notes': {
      const picture = readReviewFolder({ root: located.dir, reviewFolder: reviewFolderOf(located.dir) })
      if (!picture.ok) return { ok: false, error: picture.error }
      const notes = [...(picture.state?.notes ?? [])].sort((left, right) => compareStrings(left.id, right.id))
      return {
        ok: true,
        uri,
        mimeType: 'application/json',
        text: JSON.stringify({ notes }, null, 2)
      }
    }
    case 'acceptance': {
      const answer = await readAcceptance(located.dir, storageOf(context))
      if (!answer.ok) return { ok: false, error: answer.error }
      return {
        ok: true,
        uri,
        mimeType: 'application/json',
        text: JSON.stringify(answer, null, 2)
      }
    }
    default:
      return {
        ok: false,
        error: {
          code: 'resource-unknown',
          message: `${String(uri)} is not a recognized Video Studio resource URI.`
        }
      }
  }
}

/** What one tools/call answers on the wire, shared by the worker server and the stdio entry. */
export type McpToolCallResult = {
  content: [{ type: 'text'; text: string }]
  structuredContent?: JsonValue
  isError: boolean
}
export function mcpToolCallResult(answer: ToolAnswer): McpToolCallResult {
  const text = JSON.stringify(answer)
  return {
    content: [{ type: 'text', text }],
    structuredContent: JSON.parse(text) as JsonValue,
    isError: answer.ok !== true
  }
}

/** What one resources/read answers on the wire, shared by both paths. */
export type McpResourceContents = { contents: [{ uri: string; mimeType: string; text: string }] }
export function mcpResourceContents(
  answer: Extract<ResourceReadAnswer, { ok: true }>
): McpResourceContents {
  return { contents: [{ uri: answer.uri, mimeType: answer.mimeType, text: answer.text }] }
}

/** The four templated Episode Resources, as MCP's resources/templates/list wants them. */
export type ResourceTemplateDefinition = {
  uriTemplate: string
  name: string
  title: string
  description: string
  mimeType: string
}
export const MCP_RESOURCE_TEMPLATES: readonly ResourceTemplateDefinition[] = MCP_RESOURCES.filter((resource) =>
  resource.uri.includes('<slug>')
).map((resource) => ({
  uriTemplate: resource.uri.replace('<slug>', '{slug}'),
  name: resource.name,
  title: resource.title,
  description: resource.description,
  mimeType: resource.mimeType
}))

/** The in-memory storage both in-process paths use when no worker storage is injected. */
export function memoryToolStorage(): ToolStorage {
  return memoryStorage()
}
