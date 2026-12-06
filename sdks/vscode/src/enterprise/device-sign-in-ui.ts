import * as vscode from "vscode"
import type { AgentOidc } from "@vindcom/platform-core/enterprise-contracts/agent-oidc-provider"
import { devicePromptText } from "./device-prompt"

const COUNTDOWN_TICK_MS = 1000

export function showDeviceCode(
  prompt: AgentOidc.DevicePrompt,
  progress: vscode.Progress<{ message?: string }>,
): vscode.Disposable {
  const report = () => progress.report({ message: devicePromptText(prompt, Date.now()).message })
  report()
  const timer = setInterval(report, COUNTDOWN_TICK_MS)
  const text = devicePromptText(prompt, Date.now())
  void vscode.window.showInformationMessage(text.offer, text.action).then(async (choice) => {
    if (choice !== text.action) return
    await vscode.env.clipboard.writeText(prompt.userCode)
    await vscode.env.openExternal(vscode.Uri.parse(text.openUrl, true))
  })
  return new vscode.Disposable(() => clearInterval(timer))
}
