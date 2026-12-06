import * as vscode from "vscode"
import type { AgentBridge } from "./agent-bridge"
import {
  askQuestions,
  type QuestionInfo,
  type QuestionPickItem,
  type QuestionRequest,
  type QuestionUi,
} from "./question-choice"

interface Pickable extends vscode.QuickPickItem {
  readonly item: QuestionPickItem
}

function title(question: QuestionInfo, index: number, total: number): string {
  const header = question.header ? `Ellmgate asks: ${question.header}` : "Ellmgate asks"
  return total > 1 ? `${header} (${index + 1} of ${total})` : header
}

const vscodeQuestionUi: QuestionUi = {
  async pick(question, items, index, total) {
    const pickables: Pickable[] = items.map((item) => ({ label: item.label, description: item.description, item }))
    const options = { title: title(question, index, total), placeHolder: question.question, ignoreFocusOut: true }
    if (question.multiple) {
      const picked = await vscode.window.showQuickPick(pickables, { ...options, canPickMany: true })
      return picked?.map((entry) => entry.item)
    }
    const picked = await vscode.window.showQuickPick(pickables, options)
    return picked ? [picked.item] : undefined
  },
  async type(question) {
    return vscode.window.showInputBox({ prompt: question.question, ignoreFocusOut: true })
  },
}

export class QuestionPrompt {
  private _queue: Promise<void> = Promise.resolve()
  private readonly _seen = new Set<string>()

  constructor(private readonly ui: QuestionUi = vscodeQuestionUi) {}

  handle(request: QuestionRequest, bridge: AgentBridge): Promise<void> {
    if (this._seen.has(request.id)) return this._queue
    this._seen.add(request.id)
    this._queue = this._queue.then(() => this.answer(request, bridge))
    return this._queue
  }

  settle(requestId: string): void {
    this._seen.delete(requestId)
  }

  private async answer(request: QuestionRequest, bridge: AgentBridge): Promise<void> {
    try {
      const outcome = await askQuestions(this.ui, request)
      if (outcome.kind === "answered") {
        await bridge.replyQuestion(request.id, outcome.answers)
        return
      }
      await bridge.rejectQuestion(request.id)
    } catch (error) {
      void vscode.window.showErrorMessage(
        `Ellmgate could not send your answer: ${error instanceof Error ? error.message : "request failed"}`,
      )
    }
  }
}
