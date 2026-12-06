import { spawn as nodeSpawn } from "node:child_process"
import { closeSync, existsSync, openSync, readdirSync, readFileSync, rmSync, writeSync } from "node:fs"
import { join, relative } from "node:path"

export const HIDDEN_LAUNCHER = join(import.meta.dir, "hidden-launch.ts")

export const SPAWN_HELPER_FILES = ["src/stack/hidden-spawn.ts", "src/stack/hidden-launch.ts"] as const

export type HiddenOptions = {
  readonly cwd?: string
  readonly env?: Readonly<Record<string, string>>
}

export type HiddenResult = { readonly code: number | null; readonly stdout: string; readonly stderr: string }

export type HiddenToLog = { readonly exited: Promise<number>; readonly kill: () => void }

function envCopy(env: Readonly<Record<string, string>> | undefined): Record<string, string> | undefined {
  return env === undefined ? undefined : { ...env }
}

export function spawnHidden(argv: readonly string[], options: HiddenOptions = {}) {
  return Bun.spawn([...argv], {
    cwd: options.cwd,
    env: envCopy(options.env),
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  })
}

function spawnHiddenWithInput(argv: readonly string[], options: HiddenOptions) {
  return Bun.spawn([...argv], {
    cwd: options.cwd,
    env: envCopy(options.env),
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  })
}

export function spawnHiddenSync(
  argv: readonly string[],
  options: HiddenOptions & { readonly input?: string | Uint8Array } = {},
): HiddenResult {
  const input = options.input
  const result = Bun.spawnSync([...argv], {
    cwd: options.cwd,
    env: envCopy(options.env),
    stdin: input === undefined ? "ignore" : typeof input === "string" ? Buffer.from(input) : input,
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  })
  return { code: result.exitCode, stdout: result.stdout.toString(), stderr: result.stderr.toString() }
}

export async function pumpToFile(stream: ReadableStream<Uint8Array>, fd: number): Promise<void> {
  for await (const chunk of stream) writeSync(fd, chunk)
}

export function spawnHiddenToLog(
  argv: readonly string[],
  input: { readonly stdin: string; readonly logFile: string; readonly errFile: string } & HiddenOptions,
): HiddenToLog {
  const child = spawnHiddenWithInput(argv, { cwd: input.cwd, env: input.env })
  const out = openSync(input.logFile, "w")
  const err = openSync(input.errFile, "w")
  child.stdin.write(input.stdin)
  child.stdin.end()
  const exited = (async () => {
    try {
      await Promise.all([pumpToFile(child.stdout, out), pumpToFile(child.stderr, err)])
      return await child.exited
    } finally {
      closeSync(out)
      closeSync(err)
    }
  })()
  return { exited, kill: () => child.kill() }
}

const SERVICE_PID_WAIT_MS = 15_000

export function servicePidFile(logFile: string): string {
  return `${logFile}.pid`
}

function reportedServicePid(logFile: string, launcherPid: number): number {
  const file = servicePidFile(logFile)
  const deadline = Date.now() + SERVICE_PID_WAIT_MS
  while (Date.now() < deadline) {
    if (existsSync(file)) {
      const pid = Number(readFileSync(file, "utf8").trim())
      if (Number.isInteger(pid) && pid > 0) return pid
    }
    Bun.sleepSync(25)
  }
  return launcherPid
}

export function startHiddenDetached(input: {
  readonly argv: readonly string[]
  readonly cwd: string
  readonly env: Readonly<Record<string, string>>
  readonly logFile: string
}): number {
  const [command, ...args] = input.argv
  if (command === undefined) throw new Error("no command to start")
  if (process.platform === "win32") {
    rmSync(servicePidFile(input.logFile), { force: true })
    const child = nodeSpawn(
      process.execPath,
      ["--no-env-file", HIDDEN_LAUNCHER, input.logFile, input.cwd, command, ...args],
      { cwd: import.meta.dir, env: { ...input.env }, detached: true, windowsHide: true, stdio: "ignore" },
    )
    if (child.pid === undefined) throw new Error(`${command} did not start`)
    child.unref()
    return reportedServicePid(input.logFile, child.pid)
  }
  const log = openSync(input.logFile, "a")
  try {
    const child = nodeSpawn(command, args, {
      cwd: input.cwd,
      env: { ...input.env },
      detached: true,
      windowsHide: true,
      stdio: ["ignore", log, log],
    })
    if (child.pid === undefined) throw new Error(`${command} did not start`)
    child.unref()
    return child.pid
  } finally {
    closeSync(log)
  }
}

const BYPASS_PATTERNS: readonly RegExp[] = [
  /\bBun\.spawn(Sync)?\b/,
  /\bBun\.\$/,
  /["'](node:)?child_process["']/,
  /import\s*\{[^}]*\$[^}]*\}\s*from\s*["']bun["']/,
]

function sourceFiles(dir: string): readonly string[] {
  if (!existsSync(dir)) return []
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === "node_modules" || entry.name.startsWith(".")) return []
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return sourceFiles(path)
    return /\.(ts|tsx|mts|cts|js|mjs)$/.test(entry.name) ? [path] : []
  })
}

export function spawnBypasses(root: string, allowed: readonly string[]): readonly string[] {
  const allowedPaths = new Set(allowed.map((path) => path.replaceAll("\\", "/")))
  return sourceFiles(root).flatMap((file) => {
    const path = relative(root, file).replaceAll("\\", "/")
    if (allowedPaths.has(path)) return []
    return readFileSync(file, "utf8")
      .split("\n")
      .flatMap((line, index) => (BYPASS_PATTERNS.some((pattern) => pattern.test(line)) ? [`${path}:${index + 1}`] : []))
  })
}
