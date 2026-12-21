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
  export function writeFileSync(path: string, data: string | Uint8Array): void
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
  /** Makes a stub executable executable: the T3 cases stand in for an engine with a real file. */
  export function chmodSync(path: string, mode: number): void
}

declare module 'node:child_process' {
  export type SpawnSyncResult = {
    status: number | null
    stdout: string
    stderr: string
    /** `code: 'ENOENT'` when the program could not be started at all: how a probe learns that. */
    error?: { code?: string; message?: string }
  }
  /**
   * Runs a program to completion and collects its output. The T9 case asks `git status` this way,
   * which is a question with an answer rather than a change to the repository, and a Port's
   * `probe()` asks a Provider whether it is there at all. `cwd` is what a test that builds a real
   * repository needs: without it every command would run in whichever folder the runner started in.
   */
  export function spawnSync(
    command: string,
    args?: readonly string[],
    options?: { encoding: 'utf8'; timeout?: number; cwd?: string }
  ): SpawnSyncResult

  /** The parts of a child process the inline tier drives: start it, read it, stop it. */
  export type ChildProcess = {
    readonly pid: number | undefined
    readonly stdout: { on(event: 'data', listener: (chunk: { toString(): string }) => void): void } | null
    readonly stderr: { on(event: 'data', listener: (chunk: { toString(): string }) => void): void } | null
    kill(signal?: string): boolean
    on(event: 'exit', listener: (code: number | null, signal: string | null) => void): void
    on(event: 'error', listener: (error: { code?: string; message?: string }) => void): void
  }
  /**
   * Starts a program without waiting for it: the inline tier owns a Job from `start()` to the exit
   * it observes in `poll()`. Output is piped, never inherited, so a Job cannot draw on a console.
   */
  export function spawn(
    command: string,
    args?: readonly string[],
    options?: { cwd?: string; stdio?: readonly string[] }
  ): ChildProcess
}

declare module 'node:path' {
  export function join(...parts: string[]): string
  export function resolve(...parts: string[]): string
  export function dirname(path: string): string
  export function basename(path: string, suffix?: string): string
  export function isAbsolute(path: string): boolean
  /** The media bridge tells an mp4 from a png by its suffix, never by reading it. */
  export function extname(path: string): string
  export const sep: string
}

declare module 'node:vm' {
  /**
   * Runs a frame script against a stand-in DOM, which is how the console's tests (T8) and this
   * editor's tests reach the page a person sees without a browser.
   */
  export function runInNewContext(
    code: string,
    context?: Record<string, unknown>,
    options?: { filename?: string; timeout?: number }
  ): unknown
}

declare module 'node:crypto' {
  export type Hash = {
    update(data: string, encoding?: 'utf8'): Hash
    update(data: Uint8Array): Hash
    digest(encoding: 'hex'): string
  }
  export function createHash(algorithm: string): Hash
}

declare module 'node:os' {
  export function tmpdir(): string
}

declare module 'node:url' {
  /** Turns `import.meta.url` into the path a filesystem call takes, as the tests walk `src/`. */
  export function fileURLToPath(url: string | URL): string
}

declare module 'node:http' {
  export type AddressInfo = {
    port: number
    address: string
    family: string
  }
  export type IncomingMessage = {
    readonly method?: string
    readonly url?: string
    readonly statusCode?: number
    readonly headers: Record<string, string | string[] | undefined>
    setEncoding(encoding: 'utf8'): void
    on(event: 'data', listener: (chunk: string) => void): void
    on(event: 'end', listener: () => void): void
    on(event: 'error', listener: (error: Error) => void): void
  }
  export type ServerResponse = {
    statusCode: number
    setHeader(name: string, value: string): void
    writeHead(statusCode: number, headers?: Record<string, string>): void
    end(body?: string): void
  }
  export type Server = {
    listen(port: number, host: string, listeningListener?: () => void): Server
    close(callback?: (error?: Error) => void): Server
    closeAllConnections?(): void
    /** Lets the process exit with the port still held: a listener is not a reason to stay alive. */
    unref?(): void
    address(): AddressInfo | string | null
    once(event: 'error', listener: (error: { code?: string; message?: string }) => void): Server
    removeListener(event: 'error', listener: (error: { code?: string; message?: string }) => void): Server
  }
  export type ClientRequest = {
    write(chunk: string): void
    end(): void
    destroy(error?: Error): void
    on(event: 'error', listener: (error: Error) => void): ClientRequest
  }
  export function createServer(handler: (req: IncomingMessage, res: ServerResponse) => void): Server
  export function request(
    options: {
      hostname: string
      port: number
      path: string
      method: string
      headers?: Record<string, string | number>
      timeout?: number
    },
    callback?: (res: IncomingMessage) => void
  ): ClientRequest
}

/**
 * The ambient globals this plugin's own code needs, and nothing more. `Buffer` is how the
 * Acceptance turns a frame's bytes into the `data:` URL D2 says the HTML panel draws;
 * `process.env` is how T5 finds the gold script when it is not at its usual path on this machine,
 * and how M3-1 reads its port override; `process.platform` picks the port occupant's probe.
 */
declare const Buffer: {
  from(bytes: Uint8Array): { toString(encoding: 'base64'): string }
  from(text: string, encoding: 'base64'): Uint8Array
  /** A zero-filled buffer a test fills with deterministic bytes, so a fixture is the same twice. */
  alloc(length: number): Uint8Array
}

/** A test fixture's bytes: the same shape `Buffer.alloc` answers with. */
declare type Buffer = Uint8Array

declare const process: {
  env: Record<string, string | undefined>
  /** Node's own name for the OS: `darwin`, `linux` or `win32`. */
  platform: string
}
