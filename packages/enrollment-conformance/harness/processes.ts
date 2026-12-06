import { mkdirSync, openSync } from "node:fs"
import { dirname } from "node:path"
import { Timing, systemClock } from "./timing"

const INHERITED = [
  "PATH",
  "Path",
  "SystemRoot",
  "SYSTEMROOT",
  "windir",
  "ComSpec",
  "PATHEXT",
  "TEMP",
  "TMP",
  "TMPDIR",
  "LANG",
  "RUST_BACKTRACE",
] as const

export type Managed = {
  readonly process: ReturnType<typeof Bun.spawn>
  readonly logPath: string
  readonly stop: () => Promise<void>
}

export namespace Processes {
  export function baseEnv(): Record<string, string> {
    const env: Record<string, string> = {}
    for (const name of INHERITED) {
      const value = process.env[name]
      if (value !== undefined && value !== "") env[name] = value
    }
    return env
  }

  export function spawnLogged(command: readonly string[], env: Record<string, string>, logPath: string): Managed {
    mkdirSync(dirname(logPath), { recursive: true })
    const fd = openSync(logPath, "a")
    const child = Bun.spawn([...command], { env, stdin: "ignore", stdout: fd, stderr: fd })
    return {
      process: child,
      logPath,
      stop: async () => {
        if (child.exitCode !== null) return
        child.kill("SIGTERM")
        const exited = await Promise.race([child.exited.then(() => true), Bun.sleep(10_000).then(() => false)])
        if (!exited) child.kill("SIGKILL")
      },
    }
  }

  export async function waitForHttp(
    url: string,
    timeoutMs: number,
    accept: (status: number) => boolean = (s) => s < 500,
  ): Promise<void> {
    const outcome = await Timing.pollUntil(
      async () => {
        try {
          const response = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(5000) })
          await response.arrayBuffer()
          return response.status
        } catch {
          return 0
        }
      },
      (status) => status !== 0 && accept(status),
      { intervalMs: 1000, timeoutMs, clock: systemClock },
    )
    if (outcome.kind === "timeout")
      throw new Error(
        `${new URL(url).origin}${new URL(url).pathname} did not become ready within ${timeoutMs / 1000} s`,
      )
  }

  export async function freePort(): Promise<number> {
    const listener = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } })
    const port = listener.port
    listener.stop(true)
    return port
  }

  export async function run(
    command: readonly string[],
    env: Record<string, string>,
    options: { readonly timeoutMs?: number } = {},
  ): Promise<{ readonly code: number; readonly stdout: string; readonly stderr: string }> {
    const child = Bun.spawn([...command], { env, stdin: "ignore", stdout: "pipe", stderr: "pipe" })
    const timer = setTimeout(() => child.kill("SIGKILL"), options.timeoutMs ?? 120_000)
    try {
      const [stdout, stderr, code] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
      ])
      return { code, stdout, stderr }
    } finally {
      clearTimeout(timer)
    }
  }
}
