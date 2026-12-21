import { existsSync, mkdirSync, readFileSync } from "node:fs"
import { isAbsolute, join, resolve } from "node:path"
import { spawnHiddenSync, startHiddenDetached } from "./hidden-spawn"

const INHERITED_ENV = [
  "PATH",
  "Path",
  "PATHEXT",
  "SYSTEMROOT",
  "SystemRoot",
  "WINDIR",
  "TEMP",
  "TMP",
  "HOME",
  "USERPROFILE",
  "APPDATA",
  "LOCALAPPDATA",
  "BUN_INSTALL",
  "CARGO_HOME",
  "RUSTUP_HOME",
  "CARGO_TARGET_DIR",
  "CARGO_INCREMENTAL",
  "CARGO_BUILD_JOBS",
  "LANG",
  "TZ",
  "ComSpec",
  "PROGRAMDATA",
  "ProgramData",
  "ProgramFiles",
  "NUMBER_OF_PROCESSORS",
  "PROCESSOR_ARCHITECTURE",
]

export type Tracked = { readonly pid: number; readonly marker: string }

export function resolveTool(command: string, repoRoot: string = process.cwd()): string {
  if (isAbsolute(command)) return command
  const found = Bun.which(command)
  if (found === null) throw new Error(`${command} is not on PATH`)
  const root = resolve(repoRoot).toLowerCase()
  if (resolve(found).toLowerCase().startsWith(root))
    throw new Error(`refusing ${command} found inside the repository: ${found}`)
  return found
}

export function childEnv(extra: Readonly<Record<string, string>>): Record<string, string> {
  const base = Object.fromEntries(
    INHERITED_ENV.flatMap((name) => {
      const value = process.env[name]
      return value === undefined ? [] : [[name, value]]
    }),
  )
  return { ...base, ...extra }
}

export function startDetached(input: {
  readonly name: string
  readonly argv: readonly string[]
  readonly cwd: string
  readonly env: Readonly<Record<string, string>>
  readonly logDir: string
  readonly marker: string
}): Tracked {
  mkdirSync(input.logDir, { recursive: true })
  const [command, ...args] = input.argv
  if (command === undefined) throw new Error(`no command for ${input.name}`)
  const pid = startHiddenDetached({
    argv: [resolveTool(command), ...args],
    cwd: input.cwd,
    env: input.env,
    logFile: join(input.logDir, `${input.name}.log`),
  })
  return { pid, marker: input.marker }
}

export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

const knownCommandLines = new Map<number, string>()

export function commandLine(pid: number): string | null {
  if (!isAlive(pid)) {
    knownCommandLines.delete(pid)
    return null
  }
  const known = knownCommandLines.get(pid)
  if (known !== undefined) return known
  const line = readCommandLine(pid)
  if (line !== null && line.length > 0) knownCommandLines.set(pid, line)
  return line
}

export function freshCommandLine(pid: number): string | null {
  knownCommandLines.delete(pid)
  return commandLine(pid)
}

function readCommandLine(pid: number): string | null {
  if (process.platform === "linux") {
    const path = `/proc/${pid}/cmdline`
    return existsSync(path) ? readFileSync(path, "utf8").replaceAll("\0", " ") : null
  }
  if (process.platform === "win32") {
    const result = spawnHiddenSync([
      resolveTool("powershell"),
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").CommandLine`,
    ])
    return result.code === 0 ? result.stdout.trim() : null
  }
  const result = spawnHiddenSync([resolveTool("ps"), "-o", "command=", "-p", String(pid)])
  return result.code === 0 ? result.stdout.trim() : null
}

export function owns(tracked: Tracked, line: string | null): boolean {
  return line !== null && line.replaceAll("\\", "/").includes(tracked.marker.replaceAll("\\", "/"))
}

async function waitUntil(check: () => boolean | Promise<boolean>, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await check()) return true
    await Bun.sleep(250)
  }
  return false
}

async function portRefuses(port: number): Promise<boolean> {
  try {
    await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(1000), redirect: "manual" })
    return false
  } catch {
    return true
  }
}

export async function stopTracked(tracked: Tracked, port: number | null): Promise<void> {
  if (owns(tracked, freshCommandLine(tracked.pid))) {
    if (process.platform === "win32") {
      spawnHiddenSync([resolveTool("taskkill"), "/PID", String(tracked.pid), "/T", "/F"])
    } else {
      try {
        process.kill(-tracked.pid, "SIGTERM")
      } catch {
        process.kill(tracked.pid, "SIGTERM")
      }
    }
    if (!(await waitUntil(() => !isAlive(tracked.pid), 15_000))) throw new Error(`process ${tracked.pid} did not stop`)
  }
  if (port !== null && !(await waitUntil(() => portRefuses(port), 15_000))) {
    throw new Error(`port ${port} is still answering after its process stopped`)
  }
}

export async function waitForHttp(
  url: string,
  timeoutMs: number,
  accept: (status: number) => boolean = (s) => s < 500,
  child: Tracked | null = null,
  caFile: string | null = null,
): Promise<boolean> {
  const deadline = performance.now() + timeoutMs
  for (;;) {
    if (child !== null && !isAlive(child.pid)) return false
    const response = await fetch(url, {
      redirect: "manual",
      signal: AbortSignal.timeout(3000),
      ...(caFile === null ? {} : { tls: { ca: Bun.file(caFile) } }),
    }).catch(() => null)
    if (response !== null) {
      await response.body?.cancel()
      if (accept(response.status)) return true
    }
    const remaining = deadline - performance.now()
    if (remaining <= 0) return false
    await Bun.sleep(Math.min(1000, remaining))
  }
}

export function run(
  argv: readonly string[],
  cwd: string,
  env: Readonly<Record<string, string>> = childEnv({}),
): { readonly ok: boolean; readonly output: string } {
  const [command, ...args] = argv
  if (command === undefined) return { ok: false, output: "no command" }
  const result = spawnHiddenSync([resolveTool(command), ...args], { cwd, env })
  return { ok: result.code === 0, output: `${result.stdout}${result.stderr}` }
}
