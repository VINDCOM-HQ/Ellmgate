import * as vscode from "vscode"
import { spawn, type ChildProcess } from "child_process"
import crypto from "crypto"
import * as fs from "fs"
import * as path from "path"
import { Agent } from "undici"
import { ReleasePolicy } from "../enterprise/release-policy"
import { socketBase } from "./socket-folder"
import { EngineListening } from "./engine-listening"
import { EngineStart } from "./engine-start"
import { DevEngineCredential } from "./dev-engine-credential"
import { fetchEngine } from "./engine-fetch"
import { probeEngine, type ProbeOutcome } from "./engine-probe"
import {
  ENGINE_PASSWORD_BYTES,
  ENGINE_USERNAME,
  engineLaunchEnv,
  engineTcpArguments,
} from "@ellmgate-ai/sdk/engine-launch"

export interface AgentConnection {
  baseUrl: string
  authHeader: string | undefined
  directory: string
  dispatcher?: Agent
  socketPath?: string
  basicAuth?: { username: string; password: string }
}

export type AgentServerStatus =
  | { state: "idle" }
  | { state: "starting" }
  | { state: "ready"; connection: AgentConnection }
  | { state: "restarting"; attempt: number }
  | { state: "failed"; reason: string }

export interface AgentServerOptions {
  build: ReleasePolicy.Build
  directory: string
  cliPath: string
  devServerUrl?: string
  enterpriseEnv: Record<string, string>
  logDirectory?: string
}

const PROBE_ATTEMPTS = 40
const PROBE_INTERVAL_MS = 300
const MAX_RESTART_ATTEMPTS = 3
const RESTART_BACKOFF_MS = 1_500

function basicAuthHeader(username: string, password: string): string {
  return "Basic " + Buffer.from(`${username}:${password}`).toString("base64")
}

function readyOrThrow(outcome: ProbeOutcome): boolean {
  if (outcome.kind === "refused") throw new Error(outcome.message)
  return outcome.kind === "ready"
}

export class AgentServer implements vscode.Disposable {
  private _process: ChildProcess | undefined
  private _connection: AgentConnection | undefined
  private _status: AgentServerStatus = { state: "idle" }
  private _restartAttempts = 0
  private _disposed = false
  private _socketDir: string | undefined
  private readonly _onDidChangeStatus = new vscode.EventEmitter<AgentServerStatus>()

  readonly onDidChangeStatus = this._onDidChangeStatus.event

  constructor(private readonly options: AgentServerOptions) {}

  get connection(): AgentConnection | undefined {
    return this._connection
  }

  get status(): AgentServerStatus {
    return this._status
  }

  async restart(): Promise<AgentConnection> {
    if (this._process) {
      this._process.removeAllListeners("exit")
      this._process.kill()
      this._process = undefined
    }
    this._connection = undefined
    this._restartAttempts = 0
    return this.spawnServer()
  }

  async start(): Promise<AgentConnection> {
    if (this._connection) return this._connection
    this._restartAttempts = 0
    const developerAttach = !(typeof ELLMGATE_RELEASE_BUILD !== "undefined" && ELLMGATE_RELEASE_BUILD === true)
    if (developerAttach && this.options.devServerUrl && this.options.build === "development") {
      return this.attach(this.options.devServerUrl)
    }
    return this.spawnServer()
  }

  private logEnv(): Record<string, string> {
    return this.options.logDirectory ? { ELLMGATE_LOG_DIR: this.options.logDirectory } : {}
  }

  private setStatus(status: AgentServerStatus): void {
    this._status = status
    this._onDidChangeStatus.fire(status)
  }

  private async attach(devServerUrl: string): Promise<AgentConnection> {
    if (typeof ELLMGATE_RELEASE_BUILD !== "undefined" && ELLMGATE_RELEASE_BUILD === true) {
      throw new Error("A release build cannot attach to a developer engine.")
    }
    const baseUrl = DevEngineCredential.baseUrl(devServerUrl)
    this.setStatus({ state: "starting" })
    const basicAuth = DevEngineCredential.resolve(baseUrl, {
      username: process.env.ELLMGATE_DEV_SERVER_USERNAME,
      password: process.env.ELLMGATE_DEV_SERVER_PASSWORD,
    })
    const connection: AgentConnection = {
      baseUrl,
      authHeader: basicAuth ? basicAuthHeader(basicAuth.username, basicAuth.password) : undefined,
      directory: this.options.directory,
      basicAuth,
    }
    await this.probeOrFail(connection)
    this._connection = connection
    this.setStatus({ state: "ready", connection })
    return connection
  }

  private async probeOrFail(connection: AgentConnection): Promise<void> {
    try {
      await this.probe(connection)
    } catch (error) {
      const reason = error instanceof Error ? error.message : "The Ellmgate engine did not answer its health check."
      this.stopChild()
      this.setStatus({ state: "failed", reason })
      throw new Error(reason)
    }
  }

  private stopChild(): void {
    if (!this._process) return
    this._process.removeAllListeners("exit")
    this._process.kill()
    this._process = undefined
  }

  private async spawnServer(): Promise<AgentConnection> {
    if (process.platform === "win32") {
      return this.spawnTcpServer()
    }
    return this.spawnUnixServer()
  }

  private async spawnUnixServer(): Promise<AgentConnection> {
    this.setStatus({ state: "starting" })
    const base = socketBase(this.options.build)
    const socketDir = fs.mkdtempSync(path.join(base, "ellmgate-"))
    this._socketDir = socketDir
    const socketPath = path.join(socketDir, "engine.sock")

    const env = ReleasePolicy.sidecarEnv(this.options.build, process.env, {
      ...this.options.enterpriseEnv,
      ...this.logEnv(),
      ELLMGATE_CALLER: "vscode",
    })

    const child = spawn(this.options.cliPath, ["serve", "--socket", socketPath], {
      cwd: this.options.directory,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    })
    this._process = child

    const connection: AgentConnection = {
      baseUrl: "http://localhost",
      authHeader: undefined,
      directory: this.options.directory,
      dispatcher: new Agent({ connect: { socketPath } }),
      socketPath,
    }

    try {
      await this.awaitReady(child, connection)
    } catch (error) {
      child.kill()
      this._process = undefined
      const reason = error instanceof Error ? error.message : "Failed to start agent server"
      this.setStatus({ state: "failed", reason })
      throw new Error(reason)
    }

    child.on("exit", (code, signal) => this.handleExit(code, signal))

    this._connection = connection
    this._restartAttempts = 0
    this.setStatus({ state: "ready", connection })
    return connection
  }

  private async awaitReady(child: ChildProcess, connection: AgentConnection): Promise<void> {
    let stderr = ""
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr = (stderr + chunk.toString()).slice(-4_096)
    })
    let exitCode: number | null | undefined
    let launchError: string | undefined
    child.once("exit", (code) => {
      exitCode = code
    })
    child.once("error", (error) => {
      launchError = error.message
    })
    const build = this.options.build
    for (let attempt = 0; attempt < EngineStart.attempts(build, PROBE_INTERVAL_MS); attempt++) {
      if (this._disposed) throw new Error("Agent server disposed during startup")
      if (launchError !== undefined) throw new Error(EngineStart.launchFailed(build, this.options.cliPath, launchError))
      if (exitCode !== undefined) throw new Error(EngineStart.exited(exitCode, stderr))
      if (readyOrThrow(await this.probeOnce(connection))) return
      await new Promise((resolve) => setTimeout(resolve, PROBE_INTERVAL_MS))
    }
    throw new Error(EngineStart.timedOut(build, EngineStart.stage(stderr, false), stderr))
  }

  private async spawnTcpServer(): Promise<AgentConnection> {
    this.setStatus({ state: "starting" })
    const password = crypto.randomBytes(ENGINE_PASSWORD_BYTES).toString("hex")
    const username = ENGINE_USERNAME
    const env = ReleasePolicy.sidecarEnv(this.options.build, process.env, {
      ...this.options.enterpriseEnv,
      ...this.logEnv(),
      ELLMGATE_CALLER: "vscode",
      ...engineLaunchEnv(password),
    })

    const child = spawn(this.options.cliPath, engineTcpArguments(), {
      cwd: this.options.directory,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    })
    this._process = child

    let baseUrl: string
    try {
      const allowDevelopmentHttp =
        ReleasePolicy.allowsLoopbackHttp(this.options.build) &&
        env.ELLMGATE_ENGINE_TLS_CERT_FILE === undefined &&
        env.ELLMGATE_ENGINE_TLS_KEY_FILE === undefined
      baseUrl = await this.waitForListening(child, allowDevelopmentHttp)
    } catch (error) {
      child.kill()
      this._process = undefined
      const reason = error instanceof Error ? error.message : "Failed to start agent server"
      this.setStatus({ state: "failed", reason })
      throw new Error(reason)
    }

    const connection: AgentConnection = {
      baseUrl,
      authHeader: basicAuthHeader(username, password),
      directory: this.options.directory,
      basicAuth: { username, password },
    }

    child.on("exit", (code, signal) => this.handleExit(code, signal))

    await this.probeOrFail(connection)
    this._connection = connection
    this._restartAttempts = 0
    this.setStatus({ state: "ready", connection })
    return connection
  }

  private waitForListening(child: ChildProcess, allowDevelopmentHttp: boolean): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      let settled = false
      let stderrBuffer = ""

      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        reject(
          new Error(EngineStart.timedOut(this.options.build, EngineStart.stage(stderrBuffer, false), stderrBuffer)),
        )
      }, EngineStart.waitMs(this.options.build))

      const finish = (fn: () => void) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        fn()
      }

      const listening = EngineListening.reader(allowDevelopmentHttp)
      child.stdout?.on("data", (chunk: Buffer) => {
        const url = listening.push(chunk.toString())
        if (url !== undefined) finish(() => resolve(url))
      })

      child.stderr?.on("data", (chunk: Buffer) => {
        stderrBuffer = (stderrBuffer + chunk.toString()).slice(-4_096)
      })

      child.on("error", (error) => {
        finish(() =>
          reject(new Error(EngineStart.launchFailed(this.options.build, this.options.cliPath, error.message))),
        )
      })

      child.on("exit", (code) => {
        finish(() => reject(new Error(EngineStart.exited(code, stderrBuffer))))
      })
    })
  }

  private async probe(connection: AgentConnection): Promise<void> {
    for (let attempt = 0; attempt < PROBE_ATTEMPTS; attempt++) {
      if (this._disposed) throw new Error("Agent server disposed during startup")
      if (readyOrThrow(await this.probeOnce(connection))) return
      await new Promise((r) => setTimeout(r, PROBE_INTERVAL_MS))
    }
    throw new Error("Agent server did not become healthy")
  }

  private probeOnce(connection: AgentConnection): Promise<ProbeOutcome> {
    return probeEngine(connection, async (url, headers) => {
      const response = await fetchEngine(url, { headers, dispatcher: connection.dispatcher })
      return { status: response.status, json: () => response.json() }
    })
  }

  private handleExit(code: number | null, signal: NodeJS.Signals | null): void {
    this._process = undefined
    this._connection = undefined
    if (this._disposed) return

    if (this._restartAttempts >= MAX_RESTART_ATTEMPTS) {
      this.setStatus({
        state: "failed",
        reason: `Agent server stopped (code ${code ?? "null"}, signal ${signal ?? "none"})`,
      })
      return
    }

    this._restartAttempts++
    this.setStatus({ state: "restarting", attempt: this._restartAttempts })
    setTimeout(() => {
      if (this._disposed) return
      void this.spawnServer().catch((error) => {
        const reason = error instanceof Error ? error.message : "Restart failed"
        this.setStatus({ state: "failed", reason })
      })
    }, RESTART_BACKOFF_MS)
  }

  dispose(): void {
    this._disposed = true
    this._connection = undefined
    if (this._process) {
      this._process.removeAllListeners("exit")
      this._process.kill()
      this._process = undefined
    }
    if (this._socketDir) {
      try {
        fs.rmSync(this._socketDir, { recursive: true, force: true })
      } catch {
        void 0
      }
      this._socketDir = undefined
    }
    this._onDidChangeStatus.dispose()
  }
}
