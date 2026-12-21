import type * as vscode from "vscode"
import type { Reauthentication } from "@vindcom/platform-core/auth/reauthentication"
import * as fs from "fs/promises"
import * as path from "path"
import { ManagedPaths } from "@vindcom/platform-core/config/managed-paths"
import * as gate from "../enterprise/gate"
import type { AgentConnection } from "./agent-server"
import {
  RuntimeBearerError,
  signOutRuntime,
  updateRuntimeBearer,
  type BearerRequest,
  type HostClientIdentity,
} from "./agent-auth-runtime"
import { enrolmentRefusalText } from "./enrolment-refusal"

export function serverAuthEnv(adminConsoleUrl: string): Record<string, string> {
  return { ELLMGATE_ADMIN_CONSOLE_URL: adminConsoleUrl }
}

export class AgentAuth implements vscode.Disposable {
  private _refreshSub: vscode.Disposable | undefined
  private _refusalSub: vscode.Disposable | undefined
  private _connection: AgentConnection | undefined
  private _disposed = false
  private _explained: string | null = null

  constructor(
    private readonly request?: BearerRequest,
    private readonly identityChanged: () => void = () => undefined,
    private readonly client: HostClientIdentity = { agentType: "vscode", agentVersion: EXTENSION_VERSION },
    private readonly reauthenticate: (code: Reauthentication.Code) => void = () => undefined,
    private readonly explain: (message: string) => void = () => undefined,
  ) {}

  async activate(connection: AgentConnection): Promise<void> {
    this._connection = connection
    await fs.rm(path.join(ManagedPaths.userDir(), "session-bearer.txt"), { force: true })
    await this.syncReportingRefusal(await gate.getRuntimeHandOff())
    if (!this._refreshSub) {
      this._refreshSub = gate.onTokenRefreshed(() => {
        void this.refresh()
      })
    }
    if (!this._refusalSub) {
      this._refusalSub = gate.onIdpRefused(() => {
        void this.endAfterIdpRefusal()
      })
    }
  }

  private async refresh(): Promise<void> {
    if (this._disposed) return
    try {
      await this.syncReportingRefusal(await gate.getRuntimeHandOff())
    } catch (error) {
      if (error instanceof RuntimeBearerError && error.status === 409 && !error.enrolment) this.identityChanged()
    }
  }

  private async syncReportingRefusal(handOff: gate.RuntimeHandOff | undefined): Promise<void> {
    try {
      await this.sync(handOff)
    } catch (error) {
      if (error instanceof RuntimeBearerError && error.enrolment)
        this.explainOnce(enrolmentRefusalText(error.enrolment))
      if (!(error instanceof RuntimeBearerError) || !error.code) throw error
      this.reauthenticate(error.code)
    }
  }

  private explainOnce(message: string): void {
    if (this._explained === message) return
    this._explained = message
    this.explain(message)
  }

  private async sync(handOff: gate.RuntimeHandOff | undefined): Promise<void> {
    if (this._disposed || !this._connection || !handOff) return
    const interactive = gate.takeInteractiveHandOff()
    await updateRuntimeBearer(
      this._connection,
      handOff.bearer,
      this.request,
      this.client,
      interactive,
      handOff.authenticatedAt,
    )
  }

  async signOut(endReason?: Reauthentication.EndReason): Promise<void> {
    if (this._disposed || !this._connection) return
    await signOutRuntime(this._connection, this.request, endReason)
  }

  private async endAfterIdpRefusal(): Promise<void> {
    await this.signOut("idp_refused").catch(() => undefined)
  }

  dispose(): void {
    this._refreshSub?.dispose()
    this._refusalSub?.dispose()
    if (this._connection && !this._disposed) void signOutRuntime(this._connection, this.request).catch(() => undefined)
    this._disposed = true
  }
}
