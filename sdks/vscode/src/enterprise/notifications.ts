import * as vscode from "vscode"
import type { EnterpriseState, LicenseState, SyncStatus } from "./types"
import * as gate from "./gate"
import { LicenseChecker } from "@vindcom/platform-core/usage/license-checker"

export class Notifications implements vscode.Disposable {
  private readonly _disposables: vscode.Disposable[] = []
  private _lastSyncStatus: SyncStatus = "synced"
  private _lastLicenseNotification: string | null = null

  private constructor(private readonly _state: EnterpriseState) {
    this._disposables.push(
      gate.onSyncStatusChanged((status) => this._handleSyncStatus(status)),
      gate.onLicenseUpdated((license) => this._handleLicenseUpdate(license)),
      gate.onReauthRequired(() => this._handleReauthRequired()),
    )
  }

  static create(state: EnterpriseState): Notifications {
    return new Notifications(state)
  }

  dispose(): void {
    for (const d of this._disposables) {
      d.dispose()
    }
  }

  private _handleSyncStatus(status: SyncStatus): void {
    if (status === "error" && this._lastSyncStatus !== "error") {
      vscode.window.showWarningMessage("Enterprise config sync failed. Retrying...")
    } else if (status === "synced" && this._lastSyncStatus === "error") {
      vscode.window.showInformationMessage("Enterprise config sync restored.")
    }
    this._lastSyncStatus = status
  }

  private _handleLicenseUpdate(license: LicenseState): void {
    const key = `${license.status}-${license.expiresAt}`
    if (key === this._lastLicenseNotification) return
    this._lastLicenseNotification = key

    switch (license.status) {
      case "grace_period": {
        const msg = LicenseChecker.getWarningMessage() ?? "License is in grace period."
        vscode.window.showWarningMessage(msg)
        break
      }
      case "expired":
        vscode.window
          .showErrorMessage("Enterprise license expired. Contact your administrator.", "Open Admin Console")
          .then((action) => {
            if (action === "Open Admin Console") {
              vscode.env.openExternal(vscode.Uri.parse(this._state.adminConsoleUrl))
            }
          })
        break
      case "suspended":
        vscode.window.showErrorMessage("Enterprise license suspended. Contact your administrator.")
        break
    }
  }

  private async _handleReauthRequired(): Promise<void> {
    const action = await vscode.window.showErrorMessage(
      "Enterprise authentication expired. Please re-authenticate.",
      "Re-authenticate",
    )

    if (action === "Re-authenticate") {
      gate.requestSignIn()
      await vscode.commands.executeCommand("ellmgate.focusPanel")
    }
  }
}
