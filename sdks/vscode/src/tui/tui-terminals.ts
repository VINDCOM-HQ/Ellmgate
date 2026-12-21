import * as vscode from "vscode"
import { fetchEngine } from "../panel/engine-fetch"
import { PasswordHandoffFile } from "@vindcom/platform-core/security/password-handoff-file"
import { appendPromptRequest, resolveTerminalLaunch, type TerminalLaunch } from "../enterprise/launch-gate"
import { openWithPasswordHandoff } from "../enterprise/terminal-handoff"
import type { EnterpriseState } from "../enterprise/types"
import type { PanelController } from "../panel/panel-controller"

export const TUI_TERMINAL_NAME = "ellmgate"
export const TUI_FOCUS_CONTEXT = "ellmgate.tuiTerminalFocused"

const THEMED_ICON = { light: "images/button-dark.svg", dark: "images/button-light.svg" } as const

export type TuiTerminalDeps = {
  readonly context: vscode.ExtensionContext
  readonly panel: PanelController
  readonly enterprise: () => EnterpriseState | null
}

export function isTuiTerminal(terminal: vscode.Terminal | undefined): terminal is vscode.Terminal {
  return terminal?.name === TUI_TERMINAL_NAME
}

export function closeTuiTerminals(): void {
  vscode.window.terminals.filter(isTuiTerminal).forEach((terminal) => terminal.dispose())
}

export function findTuiTerminal(): vscode.Terminal | undefined {
  return vscode.window.terminals.find(isTuiTerminal)
}

function terminalOptions(context: vscode.ExtensionContext, launch: TerminalLaunch): vscode.TerminalOptions {
  const asUri = (relative: string) => vscode.Uri.file(context.asAbsolutePath(relative))
  return {
    name: TUI_TERMINAL_NAME,
    iconPath: { light: asUri(THEMED_ICON.light), dark: asUri(THEMED_ICON.dark) },
    location: { viewColumn: vscode.ViewColumn.Beside, preserveFocus: false },
    shellPath: launch.shellPath,
    shellArgs: launch.shellArgs,
    env: launch.env,
  }
}

function trackTuiFocus(context: vscode.ExtensionContext): void {
  const sync = (terminal: vscode.Terminal | undefined) =>
    void vscode.commands.executeCommand("setContext", TUI_FOCUS_CONTEXT, isTuiTerminal(terminal))
  context.subscriptions.push(vscode.window.onDidChangeActiveTerminal(sync))
  sync(vscode.window.activeTerminal)
}

export function tuiTerminals(deps: TuiTerminalDeps) {
  const pendingCleanups = new Set<() => void>()
  trackTuiFocus(deps.context)

  const disposeOnClose = (opened: vscode.Terminal, cleanup: () => void) => {
    pendingCleanups.add(cleanup)
    const watcher = vscode.window.onDidCloseTerminal((closed) => {
      if (closed !== opened) return
      watcher.dispose()
      pendingCleanups.delete(cleanup)
      cleanup()
    })
    deps.context.subscriptions.push(watcher)
  }

  const launch = async (): Promise<vscode.Terminal> => {
    const connection = await deps.panel.engineConnection()
    const tuiPath = await deps.panel.tuiPath()
    const adminConsoleUrl = deps.enterprise()?.adminConsoleUrl
    return openWithPasswordHandoff({
      connection,
      create: (password) => PasswordHandoffFile.create(password),
      open: (passwordFile) =>
        vscode.window.createTerminal(
          terminalOptions(
            deps.context,
            resolveTerminalLaunch({
              connection,
              tuiPath,
              directory: connection.directory,
              adminConsoleUrl,
              passwordFile,
            }),
          ),
        ),
      whenClosed: disposeOnClose,
    })
  }

  const open = async (): Promise<void> => {
    try {
      ;(await launch()).show()
    } catch (error) {
      const reason = error instanceof Error ? error.message : "The Ellmgate engine is not running."
      await vscode.window.showErrorMessage(`Ellmgate could not open the terminal: ${reason}`)
    }
  }

  const insert = async (text: string): Promise<void> => {
    try {
      const connection = await deps.panel.engineConnection()
      const request = appendPromptRequest(connection, text)
      const response = await fetchEngine(request.url, { ...request.init, dispatcher: connection.dispatcher })
      if (!response.ok) throw new Error(`The engine answered ${response.status}.`)
    } catch {
      await vscode.window.showWarningMessage("Ellmgate could not insert the reference into the terminal.")
    }
  }

  const releaseAll = (): void => {
    pendingCleanups.forEach((cleanup) => cleanup())
    pendingCleanups.clear()
  }

  return { open, insert, releaseAll }
}

export type TuiTerminals = ReturnType<typeof tuiTerminals>
