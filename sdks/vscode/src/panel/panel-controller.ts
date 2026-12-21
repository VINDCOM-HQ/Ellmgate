import * as vscode from "vscode"
import * as os from "os"
import * as path from "path"
import { fetchEngine } from "./engine-fetch"
import { LicenseChecker } from "@vindcom/platform-core/usage/license-checker"
import { EngineProvision } from "@vindcom/platform-core/enrollment/engine-provision"
import { engineErrorOf } from "@ellmgate-ai/sdk/engine-http"
import { PolicyCenter, POLICY_UPDATE_TEXT } from "./policy-center"
import { signInSettingsTransport } from "../enterprise/enrollment-core"
import { EngineSignInSettings } from "@vindcom/platform-core/auth/engine-sign-in-settings"
import { Reauthentication } from "@vindcom/platform-core/auth/reauthentication"
import { isSessionExpiredEvent } from "./session-expiry"
import * as gate from "../enterprise/gate"
import {
  engineStatusFromEvent,
  usageBlockedNotice,
  usageTransition,
  type EngineStatusUpdate,
} from "../enterprise/engine-status"
import type { EnterpriseState } from "../enterprise/types"
import type { CommunitySignIn } from "../enterprise/community-sign-in"
import { AgentServer, type AgentConnection, type AgentServerStatus } from "./agent-server"
import { AgentBridge, CompactionUnavailableError } from "./agent-bridge"
import { AgentAuth, serverAuthEnv } from "./agent-auth"
import { ChatViewProvider, type ChatViewHost } from "./chat-view-provider"
import { signedOutInventory, unreachableInventory, waitingInventory, type McpInventory } from "../mcp/inventory"
import { engineUnreachable, type McpAuthorisationOutcome } from "../mcp/authorisation"
import { engineUnreachableRevocation, type McpRevocationOutcome } from "../mcp/revocation"
import { McpTreeProvider } from "../mcp/tree"
import { SessionExportClient } from "../session-export/client"
import { SessionExportCommands } from "../session-export/commands"
import { configureWebview } from "./webview-html"
import { DiffBridge, toPermissionRequest } from "./diff-bridge"
import { validQuestionAnswers } from "./question-choice"
import { askedInSession } from "./sub-agent-request"
import { readStableWork } from "./session-work-sync"
import { HarnessPanel } from "./harness-panel"
import { showAgentsMdNotice } from "./agents-md-notice"
import { claimRecoveryNotices, showRecoveryNotices } from "./recovery-notices"
import { fetchDeviceReports, type DeviceReport } from "./device-reports"
import { currentSelectionRef, selectionDiagnostics } from "./editor-context"
import { AttachmentRefusedError, type AttachmentResult } from "./attachment-rules"
import {
  currentFileAttachment,
  droppedAttachments,
  pickAttachmentFiles,
  selectionAttachment,
} from "./attachment-source"
import {
  parseWebviewMessage,
  type AgentMode,
  type BootAction,
  type BootStage,
  type EngineFrame,
  type HostToWebviewMessage,
  type AgentSummary,
  type WebviewToHostMessage,
} from "./protocol"
import { EngineEvent } from "./engine-events"
import { engineEndpoint } from "./engine-v1"
import { ReleasePolicy } from "../enterprise/release-policy"
import { extensionLog } from "../enterprise/extension-log"
import { latch, type Latch } from "./latch"
import { StartupGuidance } from "./startup-guidance"
import { startupProblem } from "./startup-problem"
import { EngineStartError } from "./engine-start"
import { errorName } from "./boot"
import { PasswordSignIn } from "./password-sign-in"
import { SignInQueue } from "./sign-in-queue"
import { CommandSignIn } from "./command-sign-in"
import { WebviewWatchdog } from "./webview-watchdog"
import { WebviewStall } from "./webview-stall"
import { showSignInInput } from "../enterprise/auth-provider"
import { SignInStatus } from "./sign-in-status"
import { ReleaseExecutable } from "@vindcom/platform-core/security/release-executable"

const AGENT_REFRESH_INTERVAL_MS = 60_000
const SIGN_IN_SETTINGS_TIMEOUT_MS = 30_000

export type PanelHooks = {
  readonly onSessionExpired?: () => void
  readonly onAccountSwitched?: () => void
  readonly onSignedOut?: () => void
  readonly onSignedIn?: (state: EnterpriseState) => void | Promise<void>
  readonly onBootRetry?: () => void
  readonly onShowLog?: () => void
}

const SIGN_IN_INCOMPLETE = "Sign-in did not complete. Try again."
const NOT_STARTED = "Ellmgate has not started, so you cannot sign in yet. Open the Ellmgate log to see why."
const NOT_SIGNED_IN = "You are not signed in to Ellmgate."
const SIGNED_OUT = "You are signed out of Ellmgate."
const SIGN_IN_FIRST = "Sign in to Ellmgate to start a chat."
const SIGN_IN_ACTION = "Sign In"
const OPEN_CHAT_ACTION = "Open Chat"

function signedInText(state: EnterpriseState): string {
  const who = state.userEmail || state.userDisplayName
  return who ? `You are already signed in to Ellmgate as ${who}.` : "You are already signed in to Ellmgate."
}

export type PanelOptions = {
  readonly engineLogDirectory?: string
  readonly noFolderDirectory?: string
}

function bootCommand(action: BootAction): string | undefined {
  switch (action) {
    case "enrolmentStatus":
      return "ellmgate.enrollment.status"
    case "retry":
    case "showLog":
      return undefined
  }
}

function failureReason(error: unknown): string {
  if (error instanceof Error && error.message.trim() !== "") return error.message
  return "The engine stopped without saying why."
}

async function engineStep<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (error) {
    throw new EngineStartError(failureReason(error))
  }
}

function startFailureOf(error: unknown): string {
  if (error instanceof EngineStartError) return error.message
  return `The Ellmgate engine started, but the extension could not connect to it (${errorName(error)}).`
}

export class PanelController implements ChatViewHost, vscode.Disposable {
  private readonly provider: ChatViewProvider
  private readonly mcp: McpTreeProvider
  private readonly sessionExports: SessionExportCommands
  private readonly _webviews = new Set<vscode.Webview>()
  private readonly _watchdogs = new Map<vscode.Webview, WebviewWatchdog.Watch>()
  private _stallReported = false
  private _signInStatus: SignInStatus.Indicator | undefined
  private _gateSettled: Latch<void> = latch<void>()
  private _booting = true
  private _bootStage: BootStage = "starting_engine"
  private _startFailure: string | undefined
  private _startupProblem: StartupGuidance.Problem | undefined
  private readonly _awaitingGate = new Set<vscode.Webview>()
  private readonly _passwordSignIn = new PasswordSignIn()
  private readonly _signIns = new SignInQueue()
  private _editorPanel: vscode.WebviewPanel | undefined
  private _server: AgentServer | undefined
  private _bridge: AgentBridge | undefined
  private _composerAgents: AgentSummary[] = []
  private _auth: AgentAuth | undefined
  private _diffBridge: DiffBridge | undefined
  private readonly _questionReplies = new Set<string>()
  private _workRevision = 0
  private _workRefresh = 0
  private readonly _policy = new PolicyCenter({
    bridge: () => this._bridge,
    post: (message) => this.post(message),
    failed: () => this.post({ type: "panel.operation.failed", code: "request_failed" }),
  })
  private readonly _harness = new HarnessPanel({
    bridge: () => this._bridge,
    post: (message) => this.post(message),
    focused: () => vscode.window.state.focused,
    notify: (text) =>
      void vscode.window.showInformationMessage(text, OPEN_CHAT_ACTION).then((choice) => {
        if (choice === OPEN_CHAT_ACTION) void this.reveal()
      }),
  })
  private _starting: Promise<void> | undefined
  private _agentRefreshTimer: ReturnType<typeof setInterval> | undefined
  private _licenseConfirmed = false
  private _enterprise: EnterpriseState | null
  private _usageBlocked: boolean | undefined
  private readonly _disposables: vscode.Disposable[] = []

  constructor(
    private readonly extensionUri: vscode.Uri,
    enterprise: EnterpriseState | null,
    private readonly build: ReleasePolicy.Build,
    private readonly hooks: PanelHooks = {},
    private readonly options: PanelOptions = {},
  ) {
    this._enterprise = enterprise
    this.provider = new ChatViewProvider(extensionUri, this)
    this.mcp = new McpTreeProvider({
      fetchInventory: () => this.fetchMcpInventory(),
      beginAuthorisation: (name) => this.beginMcpAuthorisation(name),
      revokeCredential: (name) => this.revokeMcpCredential(name),
    })
    this.sessionExports = new SessionExportCommands({
      client: () => this.startedExportClient(),
      activeSessionId: () => this._bridge?.sessionId,
      listSessions: async () => (this._bridge ? this._bridge.listSessions().catch(() => []) : []),
    })
  }

  register(): void {
    this._diffBridge = new DiffBridge()
    const statusItem = vscode.window.createStatusBarItem("ellmgate.signIn", vscode.StatusBarAlignment.Left, 100)
    statusItem.name = SignInStatus.TOOLTIP
    this._signInStatus = new SignInStatus.Indicator(statusItem)
    this._disposables.push(
      statusItem,
      this._diffBridge,
      this.mcp,
      ...this.mcp.register(),
      gate.onLicenseUpdated(() => this.applyLicense()),
      gate.onSignInRequested(() => this.showSignIn()),
      gate.onSignedInElsewhere(
        (state) =>
          void this._signIns.after(async () => {
            await this.finishSignIn(state)
          }),
      ),
      gate.onAccountSwitched(() => this.resetForNewAccount()),
      this.sessionExports,
      ...this.sessionExports.register(),
      gate.onConfigUpdated(() => {
        void this.refreshAgents()
        void this.sessionExports.refreshGate(this.exportClient())
        void this._policy.refreshExecution()
      }),
      vscode.window.registerWebviewViewProvider(ChatViewProvider.viewType, this.provider, {
        webviewOptions: { retainContextWhenHidden: true },
      }),
    )
  }

  private async fetchMcpInventory(): Promise<McpInventory> {
    if (this._bridge) return this._bridge.fetchMcpInventory()
    if (this._booting || this._starting) return waitingInventory()
    if (!this._startupProblem && gate.signInRequired()) return signedOutInventory()
    return unreachableInventory()
  }

  private async beginMcpAuthorisation(name: string): Promise<McpAuthorisationOutcome> {
    if (!this._bridge) return engineUnreachable()
    return this._bridge.beginMcpAuthorisation(name)
  }

  private async revokeMcpCredential(name: string): Promise<McpRevocationOutcome> {
    if (!this._bridge) return engineUnreachableRevocation()
    return this._bridge.revokeMcpCredential(name)
  }

  attachWebview(
    webview: vscode.Webview,
    onDidDispose: vscode.Event<void>,
    surface: WebviewWatchdog.Surface = WebviewWatchdog.ALWAYS_VISIBLE,
  ): void {
    this._webviews.add(webview)
    this._watchdogs.set(
      webview,
      WebviewWatchdog.watch(surface, () => this.reportStalledWebview()),
    )
    const subscription = webview.onDidReceiveMessage((raw) => {
      const message = parseWebviewMessage(raw)
      if (message) void this.handleMessage(message, webview)
    })
    onDidDispose(() => {
      this._webviews.delete(webview)
      this._watchdogs.get(webview)?.dispose()
      this._watchdogs.delete(webview)
      subscription.dispose()
    })
  }

  private reportStalledWebview(): void {
    if (this._stallReported) return
    this._stallReported = true
    extensionLog().warn(WebviewStall.LOG_LINE)
    void WebviewStall.notify({
      signInPending: () => gate.signInRequired() !== null,
      show: (message, ...actions) => vscode.window.showWarningMessage(message, ...actions),
      signIn: () => this.signInFromCommand(),
      reload: async () => {
        await vscode.commands.executeCommand("workbench.action.reloadWindow")
      },
      openGuide: async (url) => {
        await vscode.env.openExternal(vscode.Uri.parse(url, true))
      },
    })
  }

  private markWebviewReady(webview: vscode.Webview): void {
    this._watchdogs.get(webview)?.ready()
    this._stallReported = false
  }

  async reveal(): Promise<void> {
    await vscode.commands.executeCommand(`${ChatViewProvider.viewType}.focus`)
  }

  async openInEditor(): Promise<void> {
    if (this._editorPanel) {
      this._editorPanel.reveal(vscode.ViewColumn.Active)
      return
    }
    const panel = vscode.window.createWebviewPanel("ellmgate.chatEditor", "Ellmgate", vscode.ViewColumn.Active, {
      retainContextWhenHidden: true,
      enableScripts: true,
    })
    panel.iconPath = vscode.Uri.joinPath(this.extensionUri, "images", "logo-mark-eg.svg")
    this._editorPanel = panel
    panel.onDidDispose(() => {
      this._editorPanel = undefined
    })
    const rendered = configureWebview(panel.webview, this.extensionUri)
    this.attachWebview(panel.webview, panel.onDidDispose, {
      visible: () => panel.visible,
      onVisibilityChanged: (listener) => panel.onDidChangeViewState(() => listener()),
    })
    await rendered
  }

  async gateSettled(): Promise<void> {
    for (;;) {
      const current = this._gateSettled
      await current.ready
      if (current === this._gateSettled) return
    }
  }

  async newSession(): Promise<void> {
    await this.reveal()
    await this.gateSettled()
    if (gate.signInRequired()) {
      this.offerSignIn()
      return
    }
    await this.ensureStarted()
    this._bridge?.newSession()
    this._harness.open(undefined)
    this.post({ type: "session.reset" })
    await this.refreshSessions()
  }

  async handleMessage(message: WebviewToHostMessage, source: vscode.Webview): Promise<void> {
    switch (message.type) {
      case "webviewReady":
        this.markWebviewReady(source)
        await this.onWebviewReady(source)
        return
      case "submitPrompt":
        await this.guardedBridge((bridge) =>
          bridge.submitPrompt(message.text, message.context, message.agent, message.attachments),
        )
        return
      case "pickAttachments":
        this.postAttachments(await pickAttachmentFiles(this.composerFileInput(message.agent)))
        return
      case "attachUris":
        this.postAttachments(await droppedAttachments(message.uris, this.composerFileInput(message.agent)))
        return
      case "submitShell":
        await this.guardedBridge((bridge) => bridge.submitShell(message.command, message.agent))
        return
      case "abort":
        await this._bridge?.abort()
        return
      case "newSession":
        await this.newSession()
        return
      case "selectSession":
        await this.selectSession(message.sessionId)
        return
      case "session.change.open":
        await this.openModelChange(message)
        return
      case "session.question.reply":
        await this.replyToQuestion(message)
        return
      case "permissionReply":
        await this.guardedBridge((bridge) => bridge.replyPermission(message.requestId, message.reply, message.message))
        return
      case "openFile":
        await this.openFile(message.path)
        return
      case "policy.choose":
        await this._policy.choose(message.choice, message.acknowledgeHold, message.agent)
        return
      case "backgroundProcess.stop":
        await this._policy.stopProcess(message.processId)
        return
      case "improvement.start":
        await this.guardedBridge((bridge) => this._harness.startImprovement(bridge, message))
        return
      case "lesson.decide":
      case "lessons.load":
      case "lesson.delete":
      case "lessons.clear":
        await this.guardedBridge(() => this._harness.handle(message))
        return
      case "signIn":
        await this.exclusiveSignIn(async () => {
          await this.doSignIn()
        })
        return
      case "signIn.password":
        await this.exclusiveSignIn(() =>
          this.doPasswordSignIn((config) => this._passwordSignIn.password(config, message.email, message.password)),
        )
        return
      case "signIn.newPassword":
        await this.exclusiveSignIn(() =>
          this.doPasswordSignIn((config) => this._passwordSignIn.newPassword(config, message.password)),
        )
        return
      case "requestSelectionContext":
        return
      case "boot.action":
        await this.runBootAction(message.action)
        return
    }
  }

  private async runBootAction(action: BootAction): Promise<void> {
    if (action === "retry") {
      this.hooks.onBootRetry?.()
      return
    }
    if (action === "showLog") {
      this.hooks.onShowLog?.()
      return
    }
    const command = bootCommand(action)
    if (!command) return
    await vscode.commands.executeCommand(command)
  }

  beginBoot(): void {
    this._gateSettled = latch<void>()
    this._booting = true
    this._startupProblem = undefined
    this._startFailure = undefined
    this._signInStatus?.update(false)
    this.setBootStage("starting_engine")
    void this.mcp.refresh()
  }

  private setBootStage(stage: BootStage): void {
    this._bootStage = stage
    if (this._booting) this.post({ type: "boot.progress", stage })
  }

  async settleStartupProblem(failure: string | undefined): Promise<void> {
    const problem =
      failure === undefined
        ? undefined
        : await startupProblem({
            failure,
            engineFailure: this._startFailure,
            connection: () => this.engineConnection(),
          })
    this._startupProblem = problem
    if (problem && problem.kind !== "engine") extensionLog().error(StartupGuidance.logLine(problem))
  }

  failActivation(): void {
    this._startupProblem = this._startFailure ? { kind: "engine", reason: this._startFailure } : { kind: "activation" }
  }

  async reinitialiseWebviews(): Promise<void> {
    await Promise.all(
      [...this._webviews]
        .filter((webview) => !this._awaitingGate.has(webview))
        .map((webview) => this.initialiseWebview((message) => this.postTo(webview, message))),
    )
  }

  private async exclusiveSignIn(run: () => Promise<void>): Promise<void> {
    await this._signIns.exclusive(run)
  }

  private resetForNewAccount(): void {
    this.teardownAgent()
    this._enterprise = null
    this.post({ type: "session.reset" })
    this.post({ type: "session.list.changed", sessions: [] })
    this.post({ type: "agent.list.changed", agents: [] })
    this.post({ type: "device_reports.changed", reports: [] })
    this.hooks.onAccountSwitched?.()
  }

  private async doSignIn(): Promise<boolean> {
    if (gate.signInRequired()?.method === "password") {
      this.showSignIn()
      return false
    }
    this.post({ type: "sign_in.started" })
    return this.finishSignIn(await gate.signIn().catch(() => null))
  }

  async signInFromCommand(): Promise<void> {
    await this.gateSettled()
    const pending = gate.signInRequired()
    if (!pending) {
      this.explainNoSignIn()
      return
    }
    await this.exclusiveSignIn(async () => {
      if (pending.method === "browser") {
        await this.doSignIn()
        return
      }
      await this.commandPasswordSignIn()
    })
  }

  private offerSignIn(): void {
    void vscode.window.showInformationMessage(SIGN_IN_FIRST, SIGN_IN_ACTION).then((choice) => {
      if (choice === SIGN_IN_ACTION) void this.signInFromCommand()
    })
  }

  private explainNoSignIn(): void {
    if (this._enterprise) {
      void vscode.window.showInformationMessage(signedInText(this._enterprise))
      return
    }
    void vscode.window.showWarningMessage(NOT_STARTED, "Show Log").then((choice) => {
      if (choice) this.hooks.onShowLog?.()
    })
  }

  private async commandPasswordSignIn(): Promise<void> {
    const config = gate.passwordSignInConfig()
    if (!config) return
    this._passwordSignIn.reset()
    const result = await CommandSignIn.password({
      ask: showSignInInput,
      password: (email, password) => this._passwordSignIn.password(config, email, password),
      newPassword: (password) => this._passwordSignIn.newPassword(config, password),
    })
    if (result.kind === "cancelled") return
    if (result.kind === "refused") {
      void vscode.window.showErrorMessage(result.text)
      return
    }
    this.post({ type: "sign_in.started" })
    const signedIn = await this.finishSignIn(await gate.completePasswordSignIn(result.tokens).catch(() => null))
    if (!signedIn) void vscode.window.showErrorMessage(SIGN_IN_INCOMPLETE)
  }

  async signOut(): Promise<void> {
    await this.gateSettled()
    if (!this._enterprise) {
      void vscode.window.showInformationMessage(NOT_SIGNED_IN)
      return
    }
    await this._signIns.after(async () => {
      await this.signOutEngine().catch(() => undefined)
      await gate.endSession()
      this.releaseSignedInAgent()
      this._enterprise = null
      this.post({ type: "session.reset" })
      this.post({ type: "session.list.changed", sessions: [] })
      this.post({ type: "agent.list.changed", agents: [] })
      this.post({ type: "device_reports.changed", reports: [] })
      this.hooks.onSignedOut?.()
      gate.requestSignIn()
      void this.mcp.refresh()
    })
    void vscode.window.showInformationMessage(SIGNED_OUT)
  }

  private releaseSignedInAgent(): void {
    this.stopAgentRefreshTimer()
    this._bridge?.dispose()
    this._bridge = undefined
    this._composerAgents = []
    void this.sessionExports.refreshGate(undefined)
    this._auth?.dispose()
    this._auth = undefined
  }

  private async doPasswordSignIn(
    submit: (config: CommunitySignIn.Config) => Promise<PasswordSignIn.Outcome>,
  ): Promise<void> {
    const config = gate.passwordSignInConfig()
    if (!config) {
      this.post({ type: "sign_in.failed", code: "sign_in_incomplete" })
      return
    }
    this.post({ type: "sign_in.started" })
    const outcome = await submit(config)
    if (outcome.kind === "step") {
      this.post(outcome.message)
      return
    }
    await this.finishSignIn(await gate.completePasswordSignIn(outcome.tokens).catch(() => null))
  }

  private async finishSignIn(state: EnterpriseState | null): Promise<boolean> {
    if (!state) {
      this.post({ type: "sign_in.failed", code: "sign_in_incomplete" })
      return false
    }
    this.refreshSignInStatus()
    try {
      await this.setEnterprise(state)
      await this.hooks.onSignedIn?.(state)
      this.post({ type: "sign_in.completed" })
      await Promise.all(
        [...this._webviews].map((webview) => this.initialiseWebview((message) => this.postTo(webview, message))),
      )
      return true
    } catch {
      this.post({ type: "sign_in.failed", code: "sign_in_incomplete" })
      return false
    }
  }

  private showSignIn(): void {
    const pending = gate.signInRequired()
    this.refreshSignInStatus()
    if (!pending) return
    this._passwordSignIn.reset()
    this.post({ type: "sign_in.required", method: pending.method })
  }

  private refreshSignInStatus(): void {
    this._signInStatus?.update(gate.signInRequired() !== null)
  }

  async attachCurrentFile(): Promise<void> {
    const result = currentFileAttachment()
    if (!result) return
    await this.reveal()
    this.postAttachments([result])
  }

  async attachSelection(): Promise<void> {
    const result = selectionAttachment()
    if (!result) return
    await this.reveal()
    this.postAttachments([result])
  }

  private composerFileInput(agent: string | undefined) {
    const selected = agent ? this._composerAgents.find((entry) => entry.name === agent) : this._composerAgents[0]
    return selected?.fileInput
  }

  private postAttachments(results: readonly AttachmentResult[]): void {
    const attachments = results.flatMap((result) => (result.ok ? [result.attachment] : []))
    const refused = results.find((result) => !result.ok)
    if (attachments.length > 0) this.post({ type: "attachments.added", attachments })
    if (refused && !refused.ok) this.post({ type: "attachments.refused", message: refused.message })
  }

  async addSelectionToChat(): Promise<void> {
    const ref = currentSelectionRef()
    if (!ref) return
    await this.reveal()
    this.post({ type: "context.added", context: ref })
  }

  async runEditorAction(kind: "explain" | "fix"): Promise<void> {
    if (this.ensureLicensed() === false) return
    const ref = currentSelectionRef()
    await this.reveal()
    const diagnostics = selectionDiagnostics()
    const instruction =
      kind === "explain"
        ? "Explain the selected code and how it works."
        : "Review the selected code for bugs and propose a fix."
    const prompt = diagnostics ? `${instruction}\n\nReported problems:\n${diagnostics}` : instruction
    await this.guardedBridge((bridge) => bridge.submitPrompt(prompt, ref ? [ref] : []))
  }

  async engineConnection(): Promise<AgentConnection> {
    await this.ensureStarted()
    const connection = this._server?.connection
    if (!connection) throw new Error("The Ellmgate engine is not running.")
    return connection
  }

  async signOutEngine(): Promise<void> {
    await this._auth?.signOut()
  }

  async engineSignInSettings(): Promise<EngineSignInSettings.Result> {
    const connection = await this.engineConnection().catch(() => undefined)
    if (!connection) return { ok: false, code: "engine_unreachable" }
    this.setBootStage("reading_settings")
    const transport = signInSettingsTransport(
      async () => connection,
      async (url, init) => {
        const response = await fetchEngine(url, init)
        return { status: response.status, body: response.body }
      },
      SIGN_IN_SETTINGS_TIMEOUT_MS,
    )
    return EngineSignInSettings.fetch(transport, {
      allowLoopbackHttp: ReleasePolicy.allowsLoopbackHttp(this.build),
    })
  }

  async setEnterprise(state: EnterpriseState | null): Promise<void> {
    this._enterprise = state
    const connection = this._server?.connection
    if (!state || !connection || this._auth) return
    this._auth = this.createAuth()
    if (await this.signInEngine(connection)) this.attachSignedInEngine(connection)
  }

  private createAuth(): AgentAuth {
    const auth = new AgentAuth(
      undefined,
      () => {
        this._bridge?.dispose()
        this._bridge = undefined
        this._composerAgents = []
        this.post({ type: "connection.status.changed", state: "restarting" })
        void this._server?.restart()
      },
      undefined,
      (code) => this.onSessionExpired(code),
      (message) => void vscode.window.showErrorMessage(message),
    )
    this._disposables.push(auth)
    return auth
  }

  private async signInEngine(connection: AgentConnection): Promise<boolean> {
    if (!this._auth) return false
    await this._auth.activate(connection)
    return true
  }

  private async provisionEngine(connection: AgentConnection): Promise<void> {
    if (!this._enterprise) return
    const answer = await EngineProvision.request(
      (url, init) => fetchEngine(url, { ...init, dispatcher: connection.dispatcher }),
      engineEndpoint(connection),
    )
    const verdict = EngineProvision.verdict(answer)
    gate.applyProvisionVerdict(verdict)
    if (verdict.kind !== "blocked") return
    if (answer && engineErrorOf(answer.status, answer.body)?.code === "engine_update_required") {
      this.post({ type: "engine.update_required" })
      void vscode.window.showWarningMessage(POLICY_UPDATE_TEXT)
      return
    }
    void vscode.window.showWarningMessage(EngineProvision.messageFor(verdict.reason, verdict.consoleHost))
  }

  applyLicense(): void {
    this._licenseConfirmed = true
    const blocked = LicenseChecker.isBlocked()
    const reason = LicenseChecker.getBlockedReason() ?? undefined
    this.post({ type: "license.changed", licenseBlocked: blocked, blockedReason: reason })
    if (blocked) {
      this.teardownAgent()
      return
    }
    void this.startOnLicense()
  }

  private async startOnLicense(): Promise<void> {
    await this.ensureStarted()
    await this.hydrate((message) => this.post(message))
  }

  onSessionExpired(code: Reauthentication.Code = Reauthentication.SESSION_EXPIRED): void {
    this.teardownAgent()
    this.post({ type: "connection.status.changed", state: "failed", code: "session_expired" })
    this.post({ type: "panel.operation.failed", code: "session_expired" })
    void gate.requireReauthentication(code)
    this.hooks.onSessionExpired?.()
  }

  private post(message: HostToWebviewMessage): void {
    for (const webview of this._webviews) void webview.postMessage(message)
  }

  private postTo(webview: vscode.Webview, message: HostToWebviewMessage): void {
    void webview.postMessage(message)
  }

  private ensureLicensed(): boolean {
    if (!this._licenseConfirmed || !LicenseChecker.isBlocked()) return true
    this.post({ type: "panel.operation.failed", code: "license_inactive" })
    return false
  }

  private teardownAgent(): void {
    this.stopAgentRefreshTimer()
    this._bridge?.dispose()
    this._bridge = undefined
    this._composerAgents = []
    this.mcp.markUnreachable()
    void this.sessionExports.refreshGate(undefined)
    this._server?.dispose()
    this._server = undefined
    this._auth?.dispose()
    this._auth = undefined
  }

  private stopAgentRefreshTimer(): void {
    if (!this._agentRefreshTimer) return
    clearInterval(this._agentRefreshTimer)
    this._agentRefreshTimer = undefined
  }

  private authMode(): AgentMode | "unconfigured" {
    if (!this._enterprise) return "unconfigured"
    return this._enterprise.authConfig.idpType === "local" ? "community" : "enterprise"
  }

  private devServerUrl(): string | undefined {
    return ReleasePolicy.devServerUrl(this.build, gate.readLaunchSetting, process.env)
  }

  private async cliPath(): Promise<string> {
    return this.binaryPath("cliPath", "ellmgate-engine")
  }

  async tuiPath(): Promise<string> {
    return this.binaryPath("tuiPath", "ellmgate-tui")
  }

  private async binaryPath(setting: "cliPath" | "tuiPath", name: ReleasePolicy.InstalledBinary): Promise<string> {
    const bundled = ReleasePolicy.bundledBinary(this.extensionUri.fsPath, name, process.platform)
    const choice = await ReleasePolicy.binary({
      build: this.build,
      name,
      bundled,
      bundledExists: await this.isFile(bundled),
      configured: ReleasePolicy.developerSetting(this.build, setting, gate.readLaunchSetting),
      installed: (binary) => ReleaseExecutable.trustedLaunchPath(binary),
    })
    if (!choice.ok) throw new Error(choice.reason)
    return choice.path
  }

  private async isFile(fsPath: string): Promise<boolean> {
    try {
      const stat = await vscode.workspace.fs.stat(vscode.Uri.file(fsPath))
      return (stat.type & vscode.FileType.File) !== 0
    } catch {
      return false
    }
  }

  private async workspaceDirectory(): Promise<string> {
    const folder = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath
    if (folder) return folder
    const empty = this.options.noFolderDirectory
    if (!empty) return os.tmpdir()
    await vscode.workspace.fs.createDirectory(vscode.Uri.file(empty))
    return empty
  }

  markGateSettled(): void {
    this._booting = false
    this.refreshSignInStatus()
    this._gateSettled.settle()
    void this.mcp.refresh()
  }

  private async onWebviewReady(source: vscode.Webview): Promise<void> {
    this.postTo(source, { type: "connection.status.changed", state: "starting" })
    if (this._booting) this.postTo(source, { type: "boot.progress", stage: this._bootStage })
    this._awaitingGate.add(source)
    try {
      await this.gateSettled()
    } finally {
      this._awaitingGate.delete(source)
    }
    await this.initialiseWebview((message) => this.postTo(source, message))
    void this._policy.refreshExecution()
  }

  private sendStartupProblem(problem: StartupGuidance.Problem, send: (message: HostToWebviewMessage) => void): void {
    send({ type: "boot.problem", problem: StartupGuidance.message(StartupGuidance.view(problem, this.build)) })
    send({ type: "panel.initialised", mode: "community", licenseBlocked: false, user: undefined })
  }

  private async initialiseWebview(send: (message: HostToWebviewMessage) => void): Promise<void> {
    if (this._startupProblem) {
      this.sendStartupProblem(this._startupProblem, send)
      return
    }
    const pending = gate.signInRequired()
    if (pending) {
      send({ type: "sign_in.required", method: pending.method })
      send({
        type: "panel.initialised",
        mode: pending.method === "browser" ? "enterprise" : "community",
        licenseBlocked: false,
        user: undefined,
      })
      return
    }
    const mode = this.authMode()
    const licenseBlocked = LicenseChecker.isBlocked()
    send({
      type: "panel.initialised",
      mode: mode === "unconfigured" ? "community" : mode,
      licenseBlocked,
      blockedReason: licenseBlocked ? (LicenseChecker.getBlockedReason() ?? undefined) : undefined,
      user: this._enterprise
        ? { email: this._enterprise.userEmail, name: this._enterprise.userDisplayName }
        : undefined,
    })
    if (mode === "unconfigured") {
      send({ type: "panel.operation.failed", code: "not_configured" })
      return
    }
    if (this._licenseConfirmed && licenseBlocked) {
      return
    }
    await this.ensureStarted()
    if (this._server?.connection) send({ type: "connection.status.changed", state: "ready" })
    await this.hydrate(send)
  }

  private async hydrate(send: (message: HostToWebviewMessage) => void): Promise<void> {
    const bridge = this._bridge
    if (!bridge) return
    const [sessions, agents] = await Promise.all([
      bridge.listSessions().catch(() => []),
      this.loadComposerAgents(bridge),
    ])
    if (this._bridge !== bridge) return
    const activeId = bridge.sessionId
    if (activeId) {
      try {
        const { messages } = await bridge.loadSession(activeId)
        if (bridge === this._bridge && bridge.verifiedSessionId === activeId) {
          send({ type: "session.loaded", messages, activeId })
          this._harness.open(activeId)
          void this.refreshSessionWork(bridge)
        }
      } catch {
        void 0
      }
    }
    if (this._bridge !== bridge) return
    send({ type: "session.list.changed", sessions, activeId: bridge.verifiedSessionId })
    send({ type: "agent.list.changed", agents })
    send({ type: "device_reports.changed", reports: [...(await this.deviceReports())] })
  }

  private async deviceReports(): Promise<readonly DeviceReport[]> {
    const connection = this._server?.connection
    if (!connection) return []
    return fetchDeviceReports(connection, async (url, init) => {
      const response = await fetchEngine(url, { ...init, dispatcher: connection.dispatcher })
      return { status: response.status, json: () => response.json() }
    })
  }

  private async refreshDeviceReports(): Promise<void> {
    if (!this._bridge) return
    this.post({ type: "device_reports.changed", reports: [...(await this.deviceReports())] })
  }

  private async refreshSessions(): Promise<void> {
    const bridge = this._bridge
    if (!bridge) return
    const sessions = await bridge.listSessions().catch(() => [])
    if (this._bridge === bridge)
      this.post({ type: "session.list.changed", sessions, activeId: bridge.verifiedSessionId })
  }

  private async loadComposerAgents(bridge: AgentBridge): Promise<AgentSummary[]> {
    const agents = await bridge.listComposerAgents().catch(() => [])
    if (bridge === this._bridge) this._composerAgents = agents
    return agents
  }

  private async refreshAgents(): Promise<void> {
    const bridge = this._bridge
    if (!bridge) return
    const agents = await this.loadComposerAgents(bridge)
    if (this._bridge === bridge) this.post({ type: "agent.list.changed", agents })
  }

  private exportClient(): SessionExportClient | undefined {
    const bridge = this._bridge
    if (!bridge) return undefined
    return new SessionExportClient((pathname, init) => bridge.engineRequest(pathname, init))
  }

  private async startedExportClient(): Promise<SessionExportClient | undefined> {
    if (this.ensureLicensed() === false) return undefined
    await this.gateSettled()
    await this.ensureStarted()
    return this.exportClient()
  }

  async openSession(sessionId: string): Promise<void> {
    await this.reveal()
    await this.selectSession(sessionId)
    await this.refreshSessions()
  }

  private async selectSession(sessionId: string): Promise<void> {
    await this.gateSettled()
    await this.ensureStarted()
    const bridge = this._bridge
    if (!bridge) return
    try {
      const { messages } = await bridge.loadSession(sessionId)
      if (this._bridge !== bridge || bridge.verifiedSessionId !== sessionId) return
      this.post({ type: "session.loaded", messages, activeId: sessionId })
      this._harness.open(sessionId)
      void this.refreshSessionWork(bridge)
      void this._policy.refresh()
    } catch {
      if (this._bridge === bridge && bridge.sessionId === sessionId) {
        this.post({ type: "panel.operation.failed", code: "session_load_failed", sessionId })
      }
    }
  }

  private async ensureStarted(): Promise<void> {
    if (this._starting) return this._starting
    if (this._server && this._server.status.state !== "failed") return
    this._server?.dispose()
    this._server = undefined
    this._starting = this.startAgent().finally(() => {
      this._starting = undefined
    })
    await this._starting
  }

  private async startAgent(): Promise<void> {
    this.post({ type: "connection.status.changed", state: "starting" })
    this.setBootStage("starting_engine")
    extensionLog().info("Starting the Ellmgate engine")
    try {
      await this.launchServer()
      this._startFailure = undefined
      extensionLog().info("The Ellmgate engine is ready")
      this.post({ type: "connection.status.changed", state: "ready" })
    } catch (error) {
      this._server?.dispose()
      this._server = undefined
      this._startFailure = startFailureOf(error)
      extensionLog().error(`The Ellmgate engine could not start: ${this._startFailure}`)
      this.post({ type: "connection.status.changed", state: "failed", code: "agent_start_failed" })
      if (this._booting) return
      this.post({ type: "panel.operation.failed", code: "agent_start_failed" })
    }
  }

  private attachSignedInEngine(connection: AgentConnection): void {
    this.bindBridge(connection)
    void this._policy.refreshExecution()
    void this.provisionEngine(connection)
  }

  private bindBridge(connection: AgentConnection): void {
    this._bridge?.dispose()
    const bridge = new AgentBridge(connection, {
      onEvent: (event) => this.forwardEvent(event),
      onStreamError: () =>
        this.post({ type: "connection.status.changed", state: "restarting", code: "event_stream_interrupted" }),
      onStreamReady: () => {
        if (this._bridge !== bridge) return
        this.post({ type: "connection.status.changed", state: "ready" })
        void this.refreshSessionWork(bridge)
        this._harness.refresh()
      },
      onSessionExpired: (code) => this.onSessionExpired(code),
      onActiveSession: (sessionId) => {
        this._harness.open(sessionId)
        void this.refreshSessions().then(() => this.refreshSessionWork(bridge))
        void this._policy.refresh()
      },
    })
    this._composerAgents = []
    this._bridge = bridge
    this._disposables.push(bridge)
    void bridge.start()
    void this.mcp.refresh()
    void this.announceRecoveryNotices(connection)
    void this.sessionExports.refreshGate(this.exportClient())
    this.stopAgentRefreshTimer()
    this._agentRefreshTimer = setInterval(() => {
      void this.refreshAgents()
      void this.refreshDeviceReports()
    }, AGENT_REFRESH_INTERVAL_MS)
  }

  private async handleServerStatus(status: AgentServerStatus): Promise<void> {
    if (status.state === "ready") {
      const previousSessionId = this._bridge?.sessionId
      const isReconnect = this._bridge !== undefined
      if (await this.signInEngine(status.connection)) this.attachSignedInEngine(status.connection)
      this.post({ type: "connection.status.changed", state: "ready" })
      if (isReconnect && previousSessionId) {
        void this.selectSession(previousSessionId)
      } else {
        void this.refreshSessions()
      }
      return
    }
    if (status.state === "restarting") {
      this.post({ type: "connection.status.changed", state: "restarting" })
      return
    }
    if (status.state === "failed") {
      extensionLog().error(`The Ellmgate engine stopped and could not be restarted: ${status.reason}`)
      this.post({ type: "connection.status.changed", state: "failed", code: "agent_restart_failed" })
    }
  }

  private async launchServer(): Promise<AgentConnection> {
    const devUrl = this.devServerUrl()
    if (this._enterprise && !this._auth) this._auth = this.createAuth()
    const enterpriseEnv = this._enterprise ? serverAuthEnv(this._enterprise.adminConsoleUrl) : {}
    const server = new AgentServer({
      build: this.build,
      directory: await this.workspaceDirectory(),
      cliPath: await engineStep(() => this.cliPath()),
      devServerUrl: devUrl,
      enterpriseEnv,
      logDirectory:
        this.build === "development" && !process.env.ELLMGATE_LOG_DIR ? this.options.engineLogDirectory : undefined,
    })
    this._server = server
    this._disposables.push(server)
    const connection = await engineStep(() => server.start())
    if (await this.signInEngine(connection)) this.attachSignedInEngine(connection)
    this._disposables.push(server.onDidChangeStatus((next) => void this.handleServerStatus(next)))
    return connection
  }

  private forwardEvent(frame: EngineFrame): void {
    if (frame.event === "question.requested") {
      if (!askedInSession(frame.data.question, this._bridge?.verifiedSessionId)) return
      this._workRevision += 1
    }
    if (frame.event === "session.plan.changed") {
      if (frame.data.sessionId !== this._bridge?.verifiedSessionId) return
      this._workRevision += 1
    }
    if (frame.event === "question.answered" || frame.event === "question.dismissed") this._workRevision += 1
    this.post({ type: "engine.event.received", frame })
    this._policy.onFrame(frame)
    this._harness.onFrame(frame, this._bridge?.verifiedSessionId)
    const { event, data } = frame
    if (event === EngineEvent.approvalRequested) this.handlePermission(data)
    if (event === EngineEvent.mcpAuthorizationRequired) void this.mcp.refresh()
    if (event === EngineEvent.resyncRequired) this.resyncAfterDroppedEvents()
    if (event === EngineEvent.instructionsSynced) void this.notifyAgentsMd(data)
    if (event === EngineEvent.provisioningChanged || event === EngineEvent.settingsChanged) {
      gate.notifyConfigUpdated()
      void this.refreshAgents()
    }
    if (isSessionExpiredEvent(event)) this.onSessionExpired()
    const status = engineStatusFromEvent(event, data)
    if (status) this.applyEngineStatus(status)
  }

  private resyncAfterDroppedEvents(): void {
    const sessionId = this._bridge?.sessionId
    if (sessionId) void this.selectSession(sessionId)
    else void this.refreshSessions()
  }

  private applyEngineStatus(status: EngineStatusUpdate): void {
    gate.applyEngineStatus(status)
    const transition = usageTransition(this._usageBlocked, status)
    this._usageBlocked = status.blocked
    if (transition === "blocked") {
      void vscode.window.showWarningMessage(usageBlockedNotice(status.reason, status.until))
      return
    }
    if (transition === "unblocked") {
      void vscode.window.showInformationMessage("Ellmgate: Usage limit lifted. You can continue.")
    }
  }

  private async announceRecoveryNotices(connection: AgentConnection): Promise<void> {
    const messages = await claimRecoveryNotices(connection, async (url, init) => {
      const response = await fetchEngine(url, { ...init, dispatcher: connection.dispatcher })
      return { status: response.status, json: () => response.json() }
    })
    showRecoveryNotices(messages, { showWarningMessage: (message) => vscode.window.showWarningMessage(message) })
  }

  private async notifyAgentsMd(data: Record<string, unknown>): Promise<void> {
    await showAgentsMdNotice(data, {
      showInformationMessage: (message, ...items) => vscode.window.showInformationMessage(message, ...items),
      showErrorMessage: (message, ...items) => vscode.window.showErrorMessage(message, ...items),
      openFolder: (folder) => vscode.env.openExternal(vscode.Uri.file(folder)),
    })
  }

  private handlePermission(data: Record<string, unknown>): void {
    if (!this._diffBridge || !this._bridge) return
    const request = toPermissionRequest(data)
    if (!request) return
    void this._diffBridge.handle(request, this._bridge)
  }

  private async openModelChange(
    message: Extract<WebviewToHostMessage, { type: "session.change.open" }>,
  ): Promise<void> {
    const bridge = this._bridge
    const diff = this._diffBridge
    const current = () => this._bridge === bridge && bridge?.verifiedSessionId === message.sessionId
    if (!bridge || !diff || !current() || !this.ensureLicensed()) return

    try {
      const change = await bridge.modelChange(message)
      if (!current() || !this.ensureLicensed()) return
      if (!change) {
        void vscode.window.showWarningMessage("That change is no longer available in this session.")
        return
      }
      await diff.openModelChange(change)
    } catch {
      if (current()) void vscode.window.showWarningMessage("Ellmgate could not open this change.")
    }
  }

  private async refreshSessionWork(bridge: AgentBridge): Promise<void> {
    const sessionId = bridge.verifiedSessionId
    if (!sessionId || this._bridge !== bridge) return
    const request = ++this._workRefresh
    const current = () =>
      this._bridge === bridge && bridge.verifiedSessionId === sessionId && this._workRefresh === request

    const data = await readStableWork(
      current,
      () => this._workRevision,
      () =>
        Promise.all([
          bridge.pendingQuestions(sessionId).catch(() => undefined),
          bridge.sessionPlan(sessionId).catch(() => undefined),
        ]),
    )
    if (current() && data) {
      const [questions, plan] = data
      this.post({ type: "session.work.loaded", sessionId, questions, plan })
    }
  }

  private async replyToQuestion(
    message: Extract<WebviewToHostMessage, { type: "session.question.reply" }>,
  ): Promise<void> {
    const { sessionId, questionId, answers } = message
    const bridge = this._bridge
    const current = () => bridge !== undefined && this._bridge === bridge && bridge.verifiedSessionId === sessionId
    const finish = (success: boolean) => {
      if (success) this._workRevision += 1
      this.post({ type: "session.question.reply.finished", sessionId, questionId, success })
    }
    if (!bridge || !current() || this.ensureLicensed() === false) {
      finish(false)
      return
    }
    if (this._questionReplies.has(questionId)) return
    this._questionReplies.add(questionId)
    try {
      const pending = await bridge.pendingQuestions(sessionId)
      if (!current() || !pending) {
        finish(false)
        return
      }
      const question = pending.find((entry) => entry.id === questionId)
      if (question && answers !== undefined && !validQuestionAnswers(question, answers)) {
        finish(false)
        return
      }
      if (question) {
        if (answers === undefined) await bridge.rejectQuestion(questionId)
        else await bridge.replyQuestion(questionId, answers)
      }
      if (current()) finish(true)
    } catch {
      if (current()) {
        finish(false)
        void this.refreshSessionWork(bridge)
      }
    } finally {
      this._questionReplies.delete(questionId)
    }
  }

  private async guardedBridge(action: (bridge: AgentBridge) => Promise<void>): Promise<void> {
    if (this.ensureLicensed() === false) return
    await this.gateSettled()
    await this.ensureStarted()
    if (!this._bridge) return
    try {
      await action(this._bridge)
    } catch (error) {
      if (this._policy.onRefusal(error)) return
      if (error instanceof CompactionUnavailableError) {
        this.post({ type: "panel.operation.failed", code: "compaction_unavailable" })
        return
      }
      if (error instanceof AttachmentRefusedError) {
        this.post({ type: "attachments.refused", message: error.message })
        return
      }
      this.post({ type: "panel.operation.failed", code: "request_failed" })
    }
  }

  private async openFile(pathname: string): Promise<void> {
    const absolute = path.isAbsolute(pathname) ? pathname : path.join(await this.workspaceDirectory(), pathname)
    await vscode.window.showTextDocument(vscode.Uri.file(absolute)).then(undefined, () => undefined)
  }

  dispose(): void {
    this._harness.dispose()
    this.stopAgentRefreshTimer()
    for (const watch of this._watchdogs.values()) watch.dispose()
    this._watchdogs.clear()
    for (const disposable of this._disposables.splice(0)) disposable.dispose()
  }
}
