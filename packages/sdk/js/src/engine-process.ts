import { spawn, spawnSync, type ChildProcess } from "node:child_process"
import { randomBytes } from "node:crypto"
import { resolveEngineCommand, taskkillPath } from "./engine-command.js"
import { awaitEngineReady } from "./engine-readiness.js"
import { ENGINE_PASSWORD_BYTES, ENGINE_USERNAME, engineLaunchEnv, engineTcpArguments } from "./engine-launch.js"

export { parseEngineListenUrl } from "./engine-readiness.js"
export { resolveEngineCommand, resolveExecutable, taskkillPath } from "./engine-command.js"

export type StartEngineOptions = {
  port?: number
  signal?: AbortSignal
  readyTimeoutMs?: number
  command?: string[]
}

export type EngineProcess = {
  url: string
  username: string
  password: string
  authorization: string
  stop(): void
}

const DEFAULT_READY_TIMEOUT_MS = 15_000

function basicAuthorization(username: string, password: string): string {
  return `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}`
}

function hasExited(child: ChildProcess): boolean {
  return child.exitCode !== null || child.signalCode !== null
}

function killWindowsTree(pid: number): boolean {
  const outcome = spawnSync(taskkillPath(), ["/pid", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true })
  return outcome.status === 0
}

function stopEngineTree(child: ChildProcess): void {
  if (hasExited(child)) return
  const treeKilled = process.platform === "win32" && child.pid !== undefined && killWindowsTree(child.pid)
  if (!treeKilled) child.kill()
}

function launch(options: StartEngineOptions, password: string): ChildProcess {
  const [program, ...prefix] = resolveEngineCommand(options.command)
  const args = [...prefix, ...engineTcpArguments(options.port)]
  return spawn(program, args, {
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
    env: {
      ...process.env,
      ...engineLaunchEnv(password),
    },
  })
}

export async function startEngine(options: StartEngineOptions = {}): Promise<EngineProcess> {
  const password = randomBytes(ENGINE_PASSWORD_BYTES).toString("hex")
  const child = launch(options, password)
  const url = await awaitEngineReady({
    child,
    allowDevelopmentHttp:
      process.env.ELLMGATE_ENV === "development" &&
      process.env.NODE_ENV !== "production" &&
      process.env.ELLMGATE_ENGINE_TLS_CERT_FILE === undefined &&
      process.env.ELLMGATE_ENGINE_TLS_KEY_FILE === undefined,
    timeoutMs: options.readyTimeoutMs ?? DEFAULT_READY_TIMEOUT_MS,
    signal: options.signal,
    onFailure: () => stopEngineTree(child),
  })
  const stopOnAbort = () => stopEngineTree(child)
  options.signal?.addEventListener("abort", stopOnAbort, { once: true })
  return {
    url,
    username: ENGINE_USERNAME,
    password,
    authorization: basicAuthorization(ENGINE_USERNAME, password),
    stop() {
      options.signal?.removeEventListener("abort", stopOnAbort)
      stopEngineTree(child)
    },
  }
}
