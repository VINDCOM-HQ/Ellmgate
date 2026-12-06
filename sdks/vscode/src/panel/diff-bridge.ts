import * as vscode from "vscode"
import type { AgentBridge, FileDiff } from "./agent-bridge"
import type { PermissionReply } from "./protocol"
import { sendDecision, type DecisionChoice } from "./approval-decision"
import {
  ALLOW_SESSION_CHOICE,
  APPROVE_CHOICE,
  REJECT_CHOICE,
  mapChoiceToReply,
  type PermissionRequest,
} from "./permission-choice"

export { toPermissionRequest, type PermissionRequest } from "./permission-choice"

const SCHEME = "ellmgate-diff"
const EDIT_PERMISSION = "edit"

class DiffContentProvider implements vscode.TextDocumentContentProvider {
  private readonly documents = new Map<string, string>()
  private readonly emitter = new vscode.EventEmitter<vscode.Uri>()

  readonly onDidChange = this.emitter.event

  set(uri: vscode.Uri, content: string): void {
    this.documents.set(uri.path, content)
  }

  provideTextDocumentContent(uri: vscode.Uri): string {
    return this.documents.get(uri.path) ?? ""
  }

  clear(): void {
    this.documents.clear()
  }

  dispose(): void {
    this.emitter.dispose()
    this.documents.clear()
  }
}

export class DiffBridge implements vscode.Disposable {
  private readonly provider = new DiffContentProvider()
  private readonly registration: vscode.Disposable
  private _counter = 0

  constructor() {
    this.registration = vscode.workspace.registerTextDocumentContentProvider(SCHEME, this.provider)
  }

  async handle(request: PermissionRequest, bridge: AgentBridge): Promise<void> {
    if (request.permission === EDIT_PERMISSION) {
      const diff = await this.resolveDiff(request, bridge)
      if (diff) await this.openDiff(diff)
      await this.decide(request.id, await this.promptEdit(diff?.path), bridge)
      return
    }
    await this.decide(request.id, await this.promptGeneric(request.permission ?? "run this action"), bridge)
  }

  private decide(approvalId: string, choice: DecisionChoice, bridge: AgentBridge): Promise<void> {
    return sendDecision(choice, {
      send: (next) => bridge.replyPermission(approvalId, next.reply, next.message),
      inform: (message) => void vscode.window.showInformationMessage(message),
      fail: (message) => void vscode.window.showErrorMessage(message),
    })
  }

  private async resolveDiff(request: PermissionRequest, bridge: AgentBridge): Promise<FileDiff | undefined> {
    const messageId = request.toolCall?.messageId
    if (!messageId) return undefined
    const diffs = await bridge.fetchDiff(messageId)
    return diffs.find((entry) => entry.status !== "deleted") ?? diffs[0]
  }

  private async openDiff(diff: FileDiff): Promise<void> {
    const id = String(this._counter++)
    const before = vscode.Uri.from({ scheme: SCHEME, path: `/before/${id}/${diff.path}` })
    const after = vscode.Uri.from({ scheme: SCHEME, path: `/after/${id}/${diff.path}` })
    this.provider.set(before, diff.before)
    this.provider.set(after, diff.after)
    await vscode.commands.executeCommand("vscode.diff", before, after, `Ellmgate proposes: ${diff.path}`, {
      preview: true,
      preserveFocus: true,
    })
  }

  private async promptEdit(file: string | undefined): Promise<{ reply: PermissionReply; message?: string }> {
    const target = file ? `edit ${file}` : "make an edit"
    const choice = await vscode.window.showInformationMessage(
      `Ellmgate wants to ${target}.`,
      APPROVE_CHOICE,
      ALLOW_SESSION_CHOICE,
      REJECT_CHOICE,
    )
    return this.resolveChoice(choice)
  }

  private async promptGeneric(permission: string): Promise<{ reply: PermissionReply; message?: string }> {
    const choice = await vscode.window.showInformationMessage(
      `Ellmgate wants to ${permission}.`,
      APPROVE_CHOICE,
      ALLOW_SESSION_CHOICE,
      REJECT_CHOICE,
    )
    return this.resolveChoice(choice)
  }

  private async resolveChoice(choice: string | undefined): Promise<{ reply: PermissionReply; message?: string }> {
    const reply = mapChoiceToReply(choice)
    if (reply !== "deny" || choice !== REJECT_CHOICE) return { reply }
    const message = await vscode.window.showInputBox({
      prompt: "Optionally tell Ellmgate why you're rejecting this",
      placeHolder: "e.g. use approach B instead",
    })
    return { reply: "deny", message: message?.trim() || undefined }
  }

  dispose(): void {
    this.registration.dispose()
    this.provider.dispose()
  }
}
