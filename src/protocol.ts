// The console <-> worker contract, declared once: src/worker.ts answers it and src/console.js
// asks for it. Names not declared here carry JSON instead of a typed shape.
export {}

declare module 'orca' {
  interface PluginRequests {
    /** Which start this worker is, read from storage. The console shows it as its liveness proof. */
    'status.get': { output: { activationCount: number } }
  }
}
