// The console <-> worker contract, declared once: src/worker.ts answers it and src/console.js
// asks for it. Names not declared here carry JSON instead of a typed shape.
import type { DescriptorMigrateAnswer, DescriptorReadAnswer, DescriptorWriteAnswer } from './descriptor.ts'

declare module 'orca' {
  interface PluginRequests {
    /** Which start this worker is, read from storage. The console shows it as its liveness proof. */
    'status.get': { output: { activationCount: number } }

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
  }
}
