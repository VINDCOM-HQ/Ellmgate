import * as vscode from "vscode"
import type { SessionSummary } from "../panel/protocol"
import type { ClientFailure, SessionExportClient } from "./client"
import type { EngineExport } from "./engine-export"
import {
  CLOSED_GATE,
  EXPORTS_CONTEXT_KEY,
  audienceItems,
  chooseAudienceScope,
  checkShareGate,
  confirmDetail,
  emptyAudience,
  errorMessage,
  exportDoneMessage,
  gateFromPolicy,
  mergeAudience,
  needsAudience,
  parseTtl,
  previewDetail,
  purposeItems,
  resolveSessionId,
  validateTtl,
  type AudienceItem,
  type ExportGate,
} from "./steps"

export interface SessionExportHost {
  client(): Promise<SessionExportClient | undefined>
  activeSessionId(): string | undefined
  listSessions(): Promise<SessionSummary[]>
}

const ENGINE_NOT_RUNNING = "The Ellmgate engine is not running. Open the Ellmgate chat and try again."
const AUDIENCE_SEARCH_DELAY_MS = 250
const COPY_ID = "Copy Export Id"

type AudienceQuickPickItem = vscode.QuickPickItem & { item: AudienceItem }

export class SessionExportCommands implements vscode.Disposable {
  private readonly _disposables: vscode.Disposable[] = []

  constructor(private readonly host: SessionExportHost) {}

  register(): vscode.Disposable[] {
    const disposables = [
      vscode.commands.registerCommand("ellmgate.shareSession", (argument: unknown) => this.share(argument)),
    ]
    this._disposables.push(...disposables)
    void applyContext(CLOSED_GATE)
    return disposables
  }

  async refreshGate(client: SessionExportClient | undefined): Promise<ExportGate> {
    const gate = client ? gateFromPolicy(await client.policy()) : CLOSED_GATE
    await applyContext(gate)
    return gate
  }

  private async liveGate(): Promise<{ client: SessionExportClient; gate: ExportGate } | undefined> {
    const client = await this.host.client()
    if (!client) {
      await vscode.window.showErrorMessage(ENGINE_NOT_RUNNING)
      return undefined
    }
    const gate = gateFromPolicy(await client.policy())
    await applyContext(gate)
    return { client, gate }
  }

  async share(argument: unknown): Promise<void> {
    const live = await this.liveGate()
    if (!live) return
    const decision = checkShareGate(live.gate)
    if (decision.refused) {
      await vscode.window.showWarningMessage(decision.message)
      return
    }
    const sessionId = resolveSessionId(argument, this.host.activeSessionId()) ?? (await this.pickSession())
    if (!sessionId) return
    await this.runShare(live.client, decision.policy, sessionId)
  }

  private async runShare(client: SessionExportClient, policy: EngineExport.Policy, sessionId: string): Promise<void> {
    const preview = await withProgress("Preparing a sealed snapshot...", () => client.preview(sessionId))
    if (!preview.ok) return showFailure(preview)
    const proceed = await vscode.window.showInformationMessage(
      `Share "${preview.data.title}"?`,
      { modal: true, detail: previewDetail(preview.data) },
      "Continue",
    )
    if (proceed !== "Continue") return

    const purpose = await pickPurpose(policy)
    if (!purpose) return

    const audience = needsAudience(purpose) ? await pickAudience(client, policy) : emptyAudience()
    if (!audience) return

    const ttlDays = await pickTtl(policy)
    if (ttlDays === undefined) return

    const choices = { title: preview.data.title, purpose, audience, ttlDays }
    const confirmed = await vscode.window.showWarningMessage(
      `Share "${preview.data.title}" now?`,
      { modal: true, detail: confirmDetail(choices) },
      "Share",
    )
    if (confirmed !== "Share") return

    const result = await withProgress("Sharing session...", () =>
      client.exportSession(sessionId, { previewId: preview.data.previewId, purpose, ttlDays, audience }),
    )
    if (!result.ok) return showFailure(result)
    const action = await vscode.window.showInformationMessage(exportDoneMessage(result.data), COPY_ID)
    if (action === COPY_ID) await vscode.env.clipboard.writeText(result.data.id)
  }

  private async pickSession(): Promise<string | undefined> {
    const sessions = await this.host.listSessions()
    if (sessions.length === 0) {
      await vscode.window.showInformationMessage("There are no sessions to share yet.")
      return undefined
    }
    const picked = await vscode.window.showQuickPick(
      sessions.map((session) => ({ label: session.title, sessionId: session.id })),
      { placeHolder: "Choose a session to share" },
    )
    return picked?.sessionId
  }

  dispose(): void {
    for (const disposable of this._disposables.splice(0)) disposable.dispose()
  }
}

async function applyContext(gate: ExportGate): Promise<void> {
  await vscode.commands.executeCommand("setContext", EXPORTS_CONTEXT_KEY, gate.enabled)
}

async function withProgress<T>(title: string, task: () => Promise<T>): Promise<T> {
  return vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title }, task)
}

async function showFailure(failure: ClientFailure): Promise<void> {
  await vscode.window.showErrorMessage(errorMessage(failure))
}

async function pickPurpose(policy: EngineExport.Policy): Promise<EngineExport.Purpose | undefined> {
  const items = purposeItems(policy)
  if (items.length === 1) return items[0]?.purpose
  const picked = await vscode.window.showQuickPick(items, { placeHolder: "Why are you sharing this session?" })
  return picked?.purpose
}

async function pickTtl(policy: EngineExport.Policy): Promise<number | undefined> {
  const value = await vscode.window.showInputBox({
    prompt: `Expiry in days (1 to ${policy.maxTtlDays})`,
    value: String(Math.min(policy.defaultTtlDays, policy.maxTtlDays)),
    validateInput: (text) => validateTtl(text, policy),
  })
  if (value === undefined) return undefined
  return parseTtl(value, policy)
}

async function pickAudience(client: SessionExportClient, policy: EngineExport.Policy) {
  const initial = await client.audience("")
  if (!initial.ok) {
    await showFailure(initial)
    return undefined
  }
  const selected = await searchAudience(client, initial.data)
  if (!selected) return undefined
  return chooseAudienceScope(
    selected,
    policy.audience.includeSubDepartments && initial.data.audience.includeSubDepartments,
    async () => {
      const choice = await vscode.window.showQuickPick(
        [
          { label: "Selected departments only", includeSubDepartments: false },
          { label: "Include their sub-departments", includeSubDepartments: true },
        ],
        { placeHolder: "Who in the selected departments may open the share?" },
      )
      return choice?.includeSubDepartments
    },
  )
}

function toQuickPickItem(item: AudienceItem): AudienceQuickPickItem {
  return { label: item.label, description: item.description, alwaysShow: true, item }
}

function searchAudience(
  client: SessionExportClient,
  initial: EngineExport.AudienceCandidates,
): Promise<readonly AudienceItem[] | undefined> {
  return new Promise((resolve) => {
    const quickPick = vscode.window.createQuickPick<AudienceQuickPickItem>()
    quickPick.canSelectMany = true
    quickPick.placeholder = "Search people, roles and departments, then press Enter"
    quickPick.items = audienceItems(initial).map(toQuickPickItem)
    const state = {
      selected: [] as readonly AudienceItem[],
      timer: undefined as ReturnType<typeof setTimeout> | undefined,
      settled: false,
    }

    const showResults = (results: readonly AudienceItem[]) => {
      const merged = mergeAudience(state.selected, results).map(toQuickPickItem)
      const keys = new Set(state.selected.map((item) => item.key))
      quickPick.items = merged
      quickPick.selectedItems = merged.filter((entry) => keys.has(entry.item.key))
    }

    const finish = (value: readonly AudienceItem[] | undefined) => {
      if (state.settled) return
      state.settled = true
      if (state.timer) clearTimeout(state.timer)
      resolve(value)
      quickPick.dispose()
    }

    quickPick.onDidChangeSelection((items) => {
      state.selected = items.map((entry) => entry.item)
    })
    quickPick.onDidChangeValue((value) => {
      if (state.timer) clearTimeout(state.timer)
      state.timer = setTimeout(() => {
        quickPick.busy = true
        void client.audience(value).then((result) => {
          quickPick.busy = false
          if (result.ok && !state.settled) showResults(audienceItems(result.data))
        })
      }, AUDIENCE_SEARCH_DELAY_MS)
    })
    quickPick.onDidAccept(() => finish(state.selected))
    quickPick.onDidHide(() => finish(undefined))
    quickPick.show()
  })
}
