import * as vscode from "vscode"
import type { EnterpriseState, LicenseState, SyncStatus } from "./types"
import * as gate from "./gate"
import { BrandingLoader } from "@vindcom/platform-core/branding/branding-loader"
import { LicenseChecker } from "@vindcom/platform-core/usage/license-checker"
import { licenseBlockedLabel, licenseBlockedText } from "./license-blocked-text"

const PRIORITY = 100

export class StatusBar implements vscode.Disposable {
  private readonly _appNameItem: vscode.StatusBarItem
  private readonly _userItem: vscode.StatusBarItem
  private readonly _licenseItem: vscode.StatusBarItem
  private readonly _syncItem: vscode.StatusBarItem
  private readonly _disposables: vscode.Disposable[] = []

  private constructor(private readonly _state: EnterpriseState) {
    this._appNameItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, PRIORITY + 3)
    this._userItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, PRIORITY + 2)
    this._licenseItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, PRIORITY + 1)
    this._syncItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, PRIORITY)

    this._disposables.push(this._appNameItem, this._userItem, this._licenseItem, this._syncItem)

    this._updateAppName()
    this._updateUser()
    this._updateLicense()
    this._updateSync("synced")

    this._appNameItem.show()
    this._userItem.show()
    this._licenseItem.show()
    this._syncItem.show()

    this._disposables.push(
      gate.onLicenseUpdated(() => this._updateLicense()),
      gate.onSyncStatusChanged((status) => this._updateSync(status)),
      gate.onConfigUpdated(() => this._updateAppName()),
      gate.onTokenRefreshed(() => this._updateUser()),
    )
  }

  static create(state: EnterpriseState): StatusBar {
    return new StatusBar(state)
  }

  dispose(): void {
    for (const d of this._disposables) {
      d.dispose()
    }
  }

  private _updateAppName(): void {
    const appName = BrandingLoader.getAppName()
    this._appNameItem.text = `$(lock) ${appName}`
    this._appNameItem.tooltip = `${appName} - Managed by your organisation`

    this._appNameItem.command = {
      title: "Open Admin Console",
      command: "vscode.open",
      arguments: [vscode.Uri.parse(this._state.adminConsoleUrl)],
    }
  }

  private _updateUser(): void {
    const email = this._state.userEmail || "Enterprise User"
    this._userItem.text = `$(person) ${email}`
    this._userItem.tooltip = `Signed in as ${email}\n${this._state.userDisplayName || ""}`
  }

  private _updateLicense(): void {
    const tier = LicenseChecker.getTier()

    const blockedReason = LicenseChecker.getBlockedReason()
    if (blockedReason) {
      this._licenseItem.text = `$(error) ${licenseBlockedLabel(blockedReason)}`
      this._licenseItem.backgroundColor = new vscode.ThemeColor("statusBarItem.errorBackground")
      this._licenseItem.tooltip = licenseBlockedText(blockedReason)
      this._licenseItem.command = {
        title: "Open Admin Console",
        command: "vscode.open",
        arguments: [vscode.Uri.parse(this._state.adminConsoleUrl)],
      }
      return
    }

    this._licenseItem.command = undefined
    const status = LicenseChecker.getStatus()
    const warnings = LicenseChecker.getWarnings()

    switch (status) {
      case "grace_period": {
        const gracePeriodMsg = LicenseChecker.getWarningMessage() ?? "License in grace period"
        this._licenseItem.text = `$(warning) ${capitalize(tier)}`
        this._licenseItem.backgroundColor = new vscode.ThemeColor("statusBarItem.warningBackground")
        this._licenseItem.tooltip = gracePeriodMsg
        break
      }
      case "active":
        this._licenseItem.text = `$(check) ${capitalize(tier)}`
        this._licenseItem.backgroundColor = undefined
        this._licenseItem.tooltip = `License: ${capitalize(tier)}`
        break
      default:
        this._licenseItem.text = `$(info) ${capitalize(tier)}`
        this._licenseItem.backgroundColor = undefined
        this._licenseItem.tooltip = warnings.join("\n") || `License: ${capitalize(tier)}`
    }
  }

  private _updateSync(status: SyncStatus): void {
    switch (status) {
      case "synced":
        this._syncItem.text = "$(check) Synced"
        this._syncItem.backgroundColor = undefined
        this._syncItem.tooltip = "Configuration synced with admin console"
        break
      case "syncing":
        this._syncItem.text = "$(sync~spin) Syncing"
        this._syncItem.backgroundColor = undefined
        this._syncItem.tooltip = "Synchronizing configuration..."
        break
      case "error":
        this._syncItem.text = "$(error) Sync Failed"
        this._syncItem.backgroundColor = new vscode.ThemeColor("statusBarItem.warningBackground")
        this._syncItem.tooltip = "Configuration sync failed. Retrying..."
        break
    }
  }
}

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1)
}
