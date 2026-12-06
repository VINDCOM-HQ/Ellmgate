import * as vscode from "vscode"
import { LicenseChecker } from "@vindcom/platform-core/usage/license-checker"
import { resolveLaunchDecision } from "../enterprise/launch-gate"
import { licenseBlockedText } from "../enterprise/license-blocked-text"
import { NOT_CONFIGURED_MESSAGE } from "../enterprise/not-configured"
import type { EnterpriseState } from "../enterprise/types"

const OPEN_CONSOLE = "Open Admin Console"

export type LicenceGuard = {
  readonly allowLaunch: () => Promise<boolean>
  readonly onLicenceChanged: () => void
}

export function licenceGuard(
  enterprise: () => EnterpriseState | null,
  closeTerminals: () => void,
  ready: () => Promise<void> = async () => undefined,
): LicenceGuard {
  const tracked = { blocked: false }

  const explain = async (reason: string): Promise<void> => {
    const state = enterprise()
    if (!state) {
      await vscode.window.showErrorMessage(reason)
      return
    }
    const choice = await vscode.window.showErrorMessage(reason, OPEN_CONSOLE)
    if (choice === OPEN_CONSOLE) await vscode.env.openExternal(vscode.Uri.parse(state.adminConsoleUrl))
  }

  const allowLaunch = async (): Promise<boolean> => {
    await ready()
    const decision = resolveLaunchDecision({
      enterprise: enterprise() !== null,
      licenseBlockedReason: LicenseChecker.getBlockedReason(),
      notConfiguredMessage: NOT_CONFIGURED_MESSAGE,
    })
    if (decision.blocked) await explain(decision.reason)
    return !decision.blocked
  }

  const onLicenceChanged = (): void => {
    const reason = LicenseChecker.getBlockedReason()
    const newlyBlocked = reason !== null && !tracked.blocked
    tracked.blocked = reason !== null
    if (!newlyBlocked) return
    closeTerminals()
    void explain(licenseBlockedText(reason))
  }

  return { allowLaunch, onLicenceChanged }
}
