import * as vscode from "vscode"
import type { AgentBridge, FileDiff } from "./agent-bridge"
import type { PermissionReply } from "./protocol"
import { sendDecision } from "./approval-decision"
import {
  REJECT_CHOICE,
  approvalChoices,
  approvalMessage,
  describeAsk,
  describeTargets,
  diffForApproval,
  mapChoiceToReply,
  offersSession,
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
    const diff = request.permission === EDIT_PERMISSION ? await this.resolveDiff(request, bridge) : undefined
    if (diff) await this.openDiff(diff)
    const ask =
      request.permission === EDIT_PERMISSION
        ? describeTargets(diff ? [diff.path] : request.patterns)
        : describeAsk(request)
    const prompt = (offerSession: boolean) => this.prompt(ask, request.permission, offerSession)
    await sendDecision(await prompt(offersSession(request)), {
      send: (next) => bridge.replyPermission(request.id, next.reply, next.message),
      reprompt: () => prompt(false),
      fail: (message) => void vscode.window.showErrorMessage(message),
    })
  }

  private async resolveDiff(request: PermissionRequest, bridge: AgentBridge): Promise<FileDiff | undefined> {
    const messageId = request.toolCall?.messageId
    if (!messageId) return undefined
    const diffs = await bridge.fetchDiff(messageId)
    return diffForApproval(diffs, request.patterns)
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

  private async prompt(
    ask: string,
    permission: string | undefined,
    offerSession: boolean,
  ): Promise<{ reply: PermissionReply; message?: string }> {
    const choice = await vscode.window.showInformationMessage(
      approvalMessage(`Ellmgate wants to ${ask}.`, permission, offerSession),
      ...approvalChoices(offerSession),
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
