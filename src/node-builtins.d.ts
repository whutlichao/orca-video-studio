// Orca's generated typings (`.orca/types`) describe the plugin API and carry no Node types, and
// this plugin ships no dependencies, so the Node members the worker and its tests call are
// declared here: exactly what this folder uses, nothing more. Add a member when a call needs it;
// adopting `@types/node` instead is a toolchain decision for its own ticket, not a per-ticket one.
// The shapes follow Node's documentation and are deliberately partial.
declare module 'node:fs' {
  export type Stats = {
    size: number
    mtimeMs: number
    isFile(): boolean
    isDirectory(): boolean
    isSymbolicLink(): boolean
  }
  /** Reads a whole file as UTF-8 text: a descriptor is text, so no byte form is declared. */
  export function readFileSync(path: string | URL, encoding: 'utf8'): string
  /**
   * Reads a whole file as bytes. A Delivery holds mp4 and png, and 认账 writes the sha256 of what is
   * there: decoding those bytes as text would hash a lossy reading instead of the file.
   */
  export function readFileSync(path: string | URL): Uint8Array
  export function writeFileSync(path: string, text: string): void
  export function copyFileSync(from: string, to: string): void
  export function existsSync(path: string): boolean
  export function readdirSync(path: string): string[]
  export function statSync(path: string): Stats
  /** Stats the link rather than following it: how the index tells a shared link from a folder. */
  export function lstatSync(path: string): Stats
  export function mkdirSync(path: string, options?: { recursive?: boolean }): void
  export function realpathSync(path: string): string
  export function mkdtempSync(prefix: string): string
  export function symlinkSync(target: string, path: string): void
  export function rmSync(path: string, options?: { recursive?: boolean; force?: boolean }): void
}

declare module 'node:child_process' {
  export type SpawnSyncResult = { status: number | null; stdout: string; stderr: string }
  /**
   * Runs a program to completion and collects its output. The T9 case asks `git status` this way,
   * which is a question with an answer rather than a change to the repository.
   */
  export function spawnSync(
    command: string,
    args?: readonly string[],
    options?: { encoding: 'utf8' }
  ): SpawnSyncResult
}

declare module 'node:path' {
  export function join(...parts: string[]): string
  export function resolve(...parts: string[]): string
  export function dirname(path: string): string
  export function basename(path: string, suffix?: string): string
  export function isAbsolute(path: string): boolean
  export const sep: string
}

declare module 'node:crypto' {
  export function createHash(algorithm: string): {
    update(data: string, encoding: 'utf8'): { digest(encoding: 'hex'): string }
    update(data: Uint8Array): { digest(encoding: 'hex'): string }
  }
}

declare module 'node:os' {
  export function tmpdir(): string
}
