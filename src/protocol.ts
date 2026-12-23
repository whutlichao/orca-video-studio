// The console <-> worker contract, declared once: src/worker.ts answers it and src/console.js
// asks for it. Names not declared here carry JSON instead of a typed shape.
import type { AdoptAnswer, AdoptInput, ClaimArtifactsAnswer, ClaimArtifactsInput } from './adopt.ts'
import type { AcceptanceAnswer, AcceptanceSignAnswer } from './acceptance.ts'
import type { DescriptorMigrateAnswer, DescriptorReadAnswer, DescriptorWriteAnswer } from './descriptor.ts'
import type { AuditEntry, RedLine } from './hooks.ts'
import type { IndexCorrectAnswer, IndexKind, IndexListAnswer, IndexScanAnswer } from './index.ts'
import type { McpServerStatus } from './mcp-server.ts'
import type { PresetAnswer } from './preset.ts'
import type {
  PlanAnswer,
  PlanInput,
  ProbeAnswer,
  ProbeInput,
  RunAnswer,
  RunInput,
  StartAnswer,
  StartInput
} from './ports.ts'
import type { RunnerHandle, RunnerSnapshot } from './runner.ts'
import type {
  QueueAnswer,
  QueueCancelAnswer,
  QueueFinishAnswer,
  QueueProgressAnswer,
  QueueRecoverAnswer,
  QueueRunAnswer
} from './queue.ts'
import type {
  MediaChunkAnswer,
  MediaMetaAnswer,
  MediaTarget,
  RerenderAnswer,
  ReviewPicture
} from './review-editor.ts'
import type {
  StageFinishAnswer,
  StageName,
  StageOutcome,
  StagePlanAnswer,
  StageRecoverAnswer,
  StageRunAnswer,
  StageStatusAnswer
} from './stages.ts'

/**
 * The places the console shows, in the order it draws them. 概览 replaced the old `episodes` name
 * when the console was redesigned (Item 94): it is the one word a person reads for 「这一期做到哪了」,
 * and the four everyday Tabs stay one word each so they fit a 360px sidebar on one line. 设置 is the
 * fifth, drawn as the gear. A name outside this list is not a Tab this build draws.
 */
export type ConsoleTab = 'overview' | 'pipeline' | 'queue' | 'acceptance' | 'settings'

/**
 * The Settings Tab's red-line area (Spec §4.7.1, T6): the rules compiled into the plugin, the
 * Preset's rules with their switches, how many of those are relaxed, and the two sentences that
 * keep a person from over-trusting them.
 */
export type RedLinesAnswer = {
  /** H1–H4: `closable: false`, and nothing in the console offers a switch for them. */
  hard: RedLine[]
  /** S1–S3: warn only, also never closable. */
  soft: RedLine[]
  /** The Preset's rules, each with its switch's current position. */
  preset: RedLine[]
  /** The ids a person has relaxed, and how many there are: the Acceptance Tab's 「有 N 条…已放宽」. */
  relaxed: string[]
  relaxedCount: number
  /** 「这是网，不是沙箱」 (Spec §4.7.2). */
  boundary: string
  /** Why `editor.save.before` is a prompt and not a wall (Spec §4.7.2 rule 3). */
  saveScope: string
}

/** What the hooks read, as the worker's cache holds it right now. */
export type RedLineCacheAnswer = {
  workspaceRoot: string | null
  currentBranch: string | null
  /** Branches the last refresh found an upstream for: what H4 refuses to force-push. */
  upstreamBranches: string[]
}

/**
 * The projects root a person configured in the Settings Tab, and which answer is in force
 * (Spec §4.8.2): `saved` is what storage holds, `effective` is what an MCP tool call reads right
 * now — the saved path when there is one, else the environment's — and `source` says which.
 */
export type ProjectsRootSource = 'settings' | 'environment' | 'unset'

export type ProjectsRootAnswer = {
  saved: string | null
  effective: string | null
  source: ProjectsRootSource
}

/**
 * The Episode the console is on (Item 94). `stage.status` and `acceptance.get` both want a `dir`,
 * and before this the console had no way to remember which Episode a person picked: it followed
 * whichever one the index listed first. This is that pick, kept in `storage:own` like `console.tab`.
 */
export type ConsoleEpisode = { slug: string; dir: string }

declare module 'orca' {
  interface PluginRequests {
    /** Which start this worker is, read from storage. The console shows it as its liveness proof. */
    'status.get': { output: { activationCount: number } }

    /**
     * The Tab a person left the console on, read from storage on every open, so a fresh worker or
     * a reopened panel draws the same place. `overview` answers when nothing is stored or the
     * stored name is one this build does not draw — including `episodes`, the name build 0.1.0
     * used, which is now a Tab this console does not have.
     */
    'console.tab.get': { output: { tab: ConsoleTab } }

    /**
     * Remembers the Tab a person picked. Refuses with `invalid_params` a name this build does not
     * draw, so a stray caller cannot leave the console on a Tab it cannot reopen.
     */
    'console.tab.set': { input: { tab: ConsoleTab }; output: { tab: ConsoleTab } }

    /**
     * The Episode a person is following, read from storage on every open. `null` until someone picks
     * one — which is not the same fact as 「the first Episode in the index」, so an untouched console
     * starts on the Overview rather than silently following an Episode nobody chose.
     */
    'console.episode.get': { input: Record<string, never>; output: ConsoleEpisode | null }

    /**
     * Remembers the Episode a person picked (Overview → 流程, or the Pipeline Tab's 切换期数). A
     * `slug` that is not kebab-case or a `dir` that is empty is refused with `invalid_params`: this
     * value is handed back to `stage.status`, so it may not be anything a caller typed.
     */
    'console.episode.set': {
      input: { slug: string; dir: string }
      output: ConsoleEpisode
    }

    /**
     * The Preset this build ships, scanned from its own folder (Item 94's Settings Tab card): its
     * name and version, whether every file it names was found and parsed, and how many Gates,
     * templates and red lines it declares. `null` when there is no Preset to report — which is a
     * different fact from a Preset that failed, and the console draws them differently.
     */
    'preset.get': { input: Record<string, never>; output: PresetAnswer | null }

    /**
     * The projects root the Settings Tab shows (Spec §4.8.2): the path a person saved, the one an
     * MCP tool would read right now, and which of the two answered. Reading costs no write.
     */
    'settings.projectsRoot.get': { input: Record<string, never>; output: ProjectsRootAnswer }

    /**
     * Saves the projects root, trimmed; an empty string clears it and falls back to the
     * environment. The key names no owner (ADR-0002), so a folder install and a published one read
     * the same setting, and the next tool call reads the new root without a restart.
     */
    'settings.projectsRoot.set': { input: { path: string }; output: ProjectsRootAnswer }

    /**
     * Current MCP listener status (Spec §4.6.3), including structured `port_conflict` details
     * (`port`, `pid`, `command`, `hint`) when 127.0.0.1:4739 is already occupied.
     */
    'mcp.status': { input: Record<string, never>; output: McpServerStatus }

    /**
     * Reads an Episode through its descriptor (ADR-0003, Spec §4.1). Says which file answered, so
     * the console can mark a `.chaoai.json` alias deprecated, and refuses with `error.code` when the
     * Episode cannot be read: `descriptor-too-new` names the plugin version that would be needed.
     */
    'descriptor.read': { input: { dir: string }; output: DescriptorReadAnswer }

    /**
     * Writes the descriptor this build writes, always as `episode.video.json`: an alias is refused
     * rather than produced. Byte-stable, so a read/write round trip keeps the same sha256.
     */
    'descriptor.write': {
      input: { dir: string; descriptor: JsonValue }
      output: DescriptorWriteAnswer
    }

    /**
     * Spec §4.1.2's explicit migration: copy the alias to `.bak-<ISO8601>`, write the canonical
     * descriptor with the old name in `aliases`, and leave the original alone. Read and write never
     * do this on their own, and a second call copies and writes nothing.
     */
    'descriptor.migrate': { input: { dir: string }; output: DescriptorMigrateAnswer }

    /**
     * Reads the Episode folders under `root` — the settings' `projectsRoot`, which the caller names
     * (Spec §4.8.1). Pure read: no descriptor, cache or directory is written. Each entry says how it
     * was decided (`declared`, `alias`, `guessed`, `unrecognized`) and which of the three kinds it
     * is; a `guessed` entry carries the words `marker` that say so. Refuses with `index-root-missing`
     * a root that is not a folder, rather than reporting it as an empty index.
     */
    'index.scan': { input: { root: string }; output: IndexScanAnswer }

    /**
     * The index the last scan remembered, or `null` before the first one. Answers without reading a
     * folder: the index lives in this plugin's storage (`storage:own`), never beside the Episodes.
     */
    'index.list': { input: Record<string, never>; output: IndexListAnswer }

    /**
     * Records a person's answer for one folder, which then outranks the heuristic on every later
     * scan. Refuses with `index-correction-invalid` a kind Spec §4.8.1 does not have, so the one
     * answer the index cannot check for itself is at least one of the three.
     */
    'index.correct': { input: { slug: string; kind: IndexKind }; output: IndexCorrectAnswer }

    /**
     * The nine rows of one Episode's Stage table, in flow order (Spec §4.2, §4.10's Pipeline Tab).
     * A Stage the descriptor does not mention is `pending`: nine Stages exist whether or not
     * anyone has run one. Reading costs no write, so the Tab may ask on every open.
     */
    'stage.status': { input: { dir: string }; output: StageStatusAnswer }

    /**
     * What running one Stage would need, as a pure calculation (Spec §4.6.1, §4.2.3 rule 4): a
     * Stage that already holds the run its current fingerprint would produce needs no Job, so a
     * plan is empty and `noop` until its inputs, the Preset or a forced rerun say otherwise.
     */
    'stage.plan': { input: { dir: string; stage: StageName; force?: boolean }; output: StagePlanAnswer }

    /**
     * Starts one Stage: records the Stage Run, and demotes the downstream rows that run made
     * untrustworthy (Spec §4.2.3 rule 1). `force` is the only way past a `noop`, and a Stage that
     * is already `running` is refused rather than started a second time.
     */
    'stage.run': {
      input: { dir: string; stage: StageName; force?: boolean; runnerId?: string }
      output: StageRunAnswer
    }

    /**
     * What a Stage Run came to — the Runner callback (Spec §4.2.1: 谁写) and the one door out of
     * `running`. A `blocked` answer must carry a closed `reason` and a machine-readable
     * `unblockedBy`, a `failed` one an error, and a `skipped` one its reason; the machine stamps
     * the times itself, so a caller cannot backdate a failure or a block.
     */
    'stage.finish': {
      input: { dir: string; stage: StageName; stageRunId?: string; result: StageOutcome }
      output: StageFinishAnswer
    }

    /**
     * What a restart leaves behind (Spec §4.2.3 rule 3, §4.10 guard 2). A worker's memory is gone
     * but the `running` row is on disk, so the Runner is asked whether it can claim the run again:
     * yes keeps observing, no marks `failed{interrupted:true}` and refuses to start it again until
     * a person has checked it — a second attempt could pay twice for work still going on outside.
     */
    'stage.recover': {
      input: { dir: string; stage: StageName; runnerRecovers: boolean }
      output: StageRecoverAnswer
    }

    /**
     * Adopts one Episode that predates this plugin (Spec §4.8.2, ADR-0011): writes the canonical
     * descriptor with all nine Stages `pending` and one empty Stage Run folder per Stage, or answers
     * `already-adopted` without writing a byte. One Episode per call, explicitly named: there is no
     * batch form and no first-run form, because the index's first look at `projects/` is a read.
     *
     * Anything already on disk is copied to `<name>.bak-<ISO8601>` first — a retired
     * `.chaoai.json` is migrated by the descriptor's own door, which leaves that copy — and
     * `deliveries/vN/` is never written.
     */
    'episode.adopt': { input: AdoptInput; output: AdoptAnswer }

    /**
     * 「按既有产物认账」(Spec §4.8.2): a separate act from adoption, and a Dry Run unless a caller
     * says otherwise (ADR-0009). It answers with one entry per Stage a Gate can judge today — which
     * Gate, on which existing artifact — and with the reason each remaining Stage stays `pending`.
     *
     * Only `dryRun: false` writes, and only into the descriptor: one `succeeded` row per claim,
     * carrying the fingerprint the Stage machine computes, so the claim is not `stale` on the next
     * read. `deliveries/vN/` is read for hashes and never rewritten.
     */
    'episode.claimArtifacts': { input: ClaimArtifactsInput; output: ClaimArtifactsAnswer }

    /**
     * Whether one capability can run here (Spec §4.3.2's `probe()`): the Program its Provider is
     * bound to, plus whatever else that Port needs — a template, a Shot table, a mix to read. A
     * Port that cannot run says why and gives a readable `remedy`, because "unavailable" without a
     * next step is not an answer a person can act on.
     *
     * `providers` binds a Provider for this call: that is how a Preset swaps one in, and how a test
     * stands a stub executable in for the engine. Left out, the built-in bindings apply and the
     * Episode's own `settings` decide which Program each one names.
     */
    'port.probe': { input: ProbeInput; output: ProbeAnswer }

    /**
     * What running one Port would need (Spec §4.3.2's `plan()`): its Jobs, one command line each,
     * and the Gates the run will collect. A pure calculation — it reads the Episode, writes nothing
     * and starts nothing — so the Pipeline Tab and a Dry Run may ask it freely.
     *
     * A Delivery's `version` is required and never incremented here (Spec §4.6.1): a plan that
     * invented `vN+1` would publish one on a retry.
     */
    'port.plan': { input: PlanInput; output: PlanAnswer }

    /**
     * Runs one Job and answers with the Stage Run result (Spec §4.3.1's `run()`), plus the handle a
     * Stage Run records, the command line as a person would type it, and where the artifacts belong.
     *
     * The tier defaults to the Port's own (§4.3.2's 默认 Runner 档) and may be overridden: `inline`
     * waits at most 30 s before answering `failed{kind:"needs-long-runner"}`, `manual` starts
     * nothing and answers `blocked{reason:"human-review"}` with the command to paste.
     */
    'port.run': { input: RunInput; output: RunAnswer }

    /**
     * Starts one Job and hands back its handle without waiting (Spec §4.3.3's `start`). The queue's
     * order is this, then `stage.run` with the handle's `runnerId`, then `runner.poll` — so a
     * restart has a `runnerId` on disk to ask `runner.recover` about (Spec §4.2.3 rule 3).
     */
    'runner.start': { input: StartInput; output: StartAnswer }

    /**
     * Where a run stands, having waited at most `waitCapMs` — never more than the inline cap of 30 s
     * (Spec §4.3.4). `gone` is not `failed`: the process vanished without an exit status, which is
     * what a killed run and a restarted worker both look like.
     */
    'runner.poll': { input: { handle: RunnerHandle; waitCapMs?: number }; output: RunnerSnapshot }

    /** Stops a run this tier owns. A manual handle owns no process, so there is nothing to stop. */
    'runner.cancel': { input: { handle: RunnerHandle }; output: { ok: true } }

    /**
     * Claims a run again after a restart, or answers `null` when this tier cannot (Spec §4.2.3 rule
     * 3). The inline tier holds a child's pipe in memory, so a restarted worker answers `null`; the
     * machine then marks the Stage `failed{interrupted:true}` through `stage.recover` and refuses to
     * queue it again until a person has checked.
     */
    'runner.recover': { input: { handle: RunnerHandle }; output: { handle: RunnerHandle | null } }

    /**
     * The machine-level serial queue over the `tts` and `avatar-gpu` Ports (Spec §4.10): what runs,
     * what waits, what a person may do with each Job, and the reading the status bar draws. Reading
     * it costs no write, so the Queue Tab may ask on every open and after every action.
     */
    'queue.get': { input: Record<string, never>; output: QueueAnswer }

    /**
     * Asks the queue to start one Stage: the admission door Spec §4.10 guard 1 describes. A Port
     * with nothing running starts the Job at once and answers its Stage Run; a busy Port answers
     * `queued` and starts nothing, so two Jobs never share one GPU; a Port whose run nobody can
     * claim answers `unrecovered-run` and starts nothing at all.
     */
    'queue.run': {
      input: { dir: string; stage: StageName; force?: boolean; runnerId?: string }
      output: QueueRunAnswer
    }

    /**
     * The Runner's callback for one Job (Spec §4.3.1's `StageRunResult`), answering through the
     * Stage machine and then freeing the Port: settling a Job promotes the next one waiting on it.
     */
    'queue.finish': {
      input: { jobId: string; result: StageOutcome }
      output: QueueFinishAnswer
    }

    /**
     * A Job's progress, as `RunContext.onProgress` reports it. Kept off the status bar on purpose:
     * the reading changes when a Job starts or settles, never with the percentage (Spec §4.10).
     */
    'queue.progress': {
      input: { jobId: string; done: number; total: number }
      output: QueueProgressAnswer
    }

    /**
     * Claims a `running` Job again after a restart whose Runner still owns it (Spec §4.2.3 rule 3).
     * Until this is answered, the Port refuses new work with `unrecovered-run`; the Queue Tab
     * offers this one action and `cancel`, and nothing else.
     */
    'queue.recover': { input: { jobId: string }; output: QueueRecoverAnswer }

    /**
     * Lets one Job go: a queued or waiting-on-a-person one is dropped, and a `running` one is closed
     * as `failed{kind:"cancelled"}` so the descriptor never keeps claiming work nobody watches.
     */
    'queue.cancel': { input: { jobId: string }; output: QueueCancelAnswer }

    /**
     * One Episode's Acceptance (Spec §4.10, T5): the six machine Gates judged against the Preset's
     * own `gates/` file, each with its threshold, its reading and the room left, plus the human
     * review items and whether a person has signed them. Costs no write, so the Tab asks on every
     * open; `dir` may be left out, and then the remembered index's first Episode answers, which is
     * how the console names no path. A machine track that is all green is still not `passed` until
     * every review item is signed — that door is the ticket's hard criterion.
     */
    'acceptance.get': { input: { dir?: string }; output: AcceptanceAnswer }

    /**
     * The Tab's 重跑 Gate: the same judgment as `acceptance.get`, and then the conclusion is
     * recorded in this plugin's storage (`storage:own`), which is the only place a conclusion may
     * live — the Episode folder is a snapshot this plugin reads, and a cleanup must not take the
     * record with it. ADR-0002: the key names the domain, never the install source.
     */
    'acceptance.judge': { input: { dir?: string }; output: AcceptanceAnswer }

    /**
     * Signs or unsigns one human review item (Spec §4.10's 标记已复核), in this plugin's storage
     * only. The machine stamps the time; an item the Preset does not declare is refused with
     * `review-item-unknown` rather than remembered, because a signature nothing reads is a lie
     * about the Acceptance.
     */
    'acceptance.sign': {
      input: { dir?: string; item: string; signed?: boolean }
      output: AcceptanceSignAnswer
    }

    /**
     * Media Bridge (ADR-0007, D3): the bytes of one Note image or one Shot clip, as a count and a
     * chunking — never a path. `dir` names an Episode folder for a test; a frame never sends one.
     */
    'media.meta': {
      input: { dir?: string; review?: string | null; target: MediaTarget }
      output: MediaMetaAnswer
    }

    /** One chunk of that file: independently base64-padded, decoded one chunk at a time in the frame. */
    'media.chunk': {
      input: { dir?: string; review?: string | null; target: MediaTarget; index: number }
      output: MediaChunkAnswer
    }

    /**
     * What the Review Desk's own folder already holds (Spec §4.8.3): the Shot list, the Note list,
     * the queue's ids and each Note folder's images, read and never written.
     */
    'review.picture': {
      input: { dir?: string; review?: string | null } | undefined
      output: ReviewPicture
    }

    /**
     * The Rerender plan (Spec §4.9.1): only the Shots a Note touches, plus `neighbors` either side;
     * the rest keep the artifact hash the answer carries.
     */
    'review.rerender': {
      input: {
        dir?: string
        review?: string | null
        document: JsonValue
        notes?: string[]
        neighbors?: number | boolean
      }
      output: RerenderAnswer
    }

    /**
     * The Settings Tab's red-line area (Spec §4.7.1, T6): H1–H4 (read-only), S1–S3 (warn only), the
     * Preset's rules with their per-rule switches, the count of relaxed ones, and the two sentences
     * that say what this is — 「这是网，不是沙箱」 and why a save is only the last prompt. Reading
     * costs no write, so the Tab asks on every open and after every switch.
     */
    'hooks.redlines': { input: Record<string, never>; output: RedLinesAnswer }

    /**
     * Turns one of the Preset's rules off or on (Spec §4.7.1's 逐条可关). The switch position is
     * kept in this plugin's storage, so a restart still reports the same 「有 N 条…已放宽」. An id
     * that is not one of the Preset's rules — H1–H4 above all — is refused with `invalid_params`:
     * a hard red line has no switch to flip.
     */
    'hooks.preset.set': { input: { id: string; enabled: boolean }; output: RedLinesAnswer }

    /**
     * Loads a Preset's `preset.json.redLines[]` as data (Spec §4.7.1). A rule whose `id` collides
     * with H1–H4, a duplicate id, a missing field or a pattern that will not compile is refused
     * at this door with `invalid_params`, before the judgement path could ever meet it.
     */
    'hooks.preset.load': { input: { redLines: JsonValue }; output: RedLinesAnswer }

    /**
     * What `agent.tool.after` observed, newest first (Spec §4.7.1 row 3). In memory only: the audit
     * is a reading of this worker start, never a file and never a storage key.
     */
    'hooks.audit': { input: Record<string, never>; output: { entries: AuditEntry[] } }

    /**
     * The cache H4 and H2 judge against, as the worker holds it. Reading it in the Settings Tab is
     * how a person can see *why* a force-push was refused: it names the branch with the upstream.
     */
    'hooks.cache.get': { input: Record<string, never>; output: RedLineCacheAnswer }

    /**
     * Reads the workspace list and asks `git` which branches have an upstream, outside the hook
     * (Spec §4.7.2 rule 2: the judgement path only reads what this refresh filled in).
     */
    'hooks.cache.refresh': { input: Record<string, never>; output: RedLineCacheAnswer }
  }

  /** What the worker pushes to open consoles; the status bar item's command is the only sender. */
  interface PluginPanelEvents {
    /**
     * Selects `tab`. `focus` also puts keyboard focus on it, which is what pressing the status bar
     * item asks for (Spec §4.10); a closed console picks the Tab up from storage when it opens.
     */
    'console.tab': { tab: ConsoleTab; focus: boolean }

    /**
     * The queue changed: a Job started, settled, was cancelled, or a Port's claim went stale. The
     * Queue Tab redraws from the answer it carries, so an open console never shows a Job that is
     * already gone. Progress is deliberately not posted here.
     */
    'queue.changed': QueueAnswer

    /** Pushed when the MCP server hits a port conflict or listener error (Spec §4.6.3). */
    'mcp.status': McpServerStatus
  }
}
