import * as vscode from "vscode"
import { activeFileMention } from "./active-file"
import type { LicenceGuard } from "./licence-guard"
import { findTuiTerminal, isTuiTerminal, type TuiTerminals } from "./tui-terminals"

export function tuiCommands(terminals: TuiTerminals, guard: LicenceGuard): vscode.Disposable[] {
  const openFresh = async () => {
    if (await guard.allowLaunch()) await terminals.open()
  }

  const focusOrOpen = async () => {
    const existing = findTuiTerminal()
    if (!existing) return openFresh()
    if (await guard.allowLaunch()) existing.show()
  }

  const mentionActiveFile = async () => {
    const mention = activeFileMention()
    const target = vscode.window.activeTerminal
    if (!mention || !isTuiTerminal(target)) return
    if (!(await guard.allowLaunch())) return
    await terminals.insert(mention)
    target.show()
  }

  return [
    vscode.commands.registerCommand("ellmgate.openNewTerminal", openFresh),
    vscode.commands.registerCommand("ellmgate.openTerminal", focusOrOpen),
    vscode.commands.registerCommand("ellmgate.addFilepathToTerminal", mentionActiveFile),
  ]
}
