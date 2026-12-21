// The console <-> worker contract, declared once: src/worker.ts answers it and src/console.js
// asks for it. Names not declared here carry JSON instead of a typed shape.
import type { DescriptorMigrateAnswer, DescriptorReadAnswer, DescriptorWriteAnswer } from './descriptor.ts'
import type { IndexCorrectAnswer, IndexKind, IndexListAnswer, IndexScanAnswer } from './index.ts'

/**
 * The five places the console shows, in the order it draws them (Spec §4.10). M0 answers every one
 * with an empty state; a name outside this list is not a Tab this build draws.
 */
export type ConsoleTab = 'episodes' | 'pipeline' | 'queue' | 'acceptance' | 'settings'

declare module 'orca' {
  interface PluginRequests {
    /** Which start this worker is, read from storage. The console shows it as its liveness proof. */
    'status.get': { output: { activationCount: number } }

    /**
     * The Tab a person left the console on, read from storage on every open and refresh, so a fresh
     * worker or a reopened panel draws the same place. `episodes` answers when nothing is stored or
     * the stored name is one this build does not draw.
     */
    'console.tab.get': { output: { tab: ConsoleTab } }

    /**
     * Remembers the Tab a person picked. Refuses with `invalid_params` a name this build does not
     * draw, so a stray caller cannot leave the console on a Tab it cannot reopen.
     */
    'console.tab.set': { input: { tab: ConsoleTab }; output: { tab: ConsoleTab } }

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
  }

  /** What the worker pushes to open consoles; the status bar item's command is the only sender. */
  interface PluginPanelEvents {
    /**
     * Selects `tab`. `focus` also puts keyboard focus on it, which is what pressing the status bar
     * item asks for (Spec §4.10); a closed console picks the Tab up from storage when it opens.
     */
    'console.tab': { tab: ConsoleTab; focus: boolean }
  }
}
