import type * as vscode from "vscode"
import type { License } from "@vindcom/platform-core/schemas/license"

export interface EnterpriseAuthConfig {
  tenantId: string
  clientId: string
  adminConsoleUrl: string
  scopes: string[]
  discoveryUrl?: string
  issuer?: string
  idpType?: string
  redirectUri?: string
  tokenExchangeEndpoint?: string
}

export interface TokenSet {
  accessToken: string
  refreshToken: string
  idToken?: string
  expiresAt: number
  scope?: string
}

export interface BootstrapContext {
  userObjectId: string
  userEmail: string
  userDisplayName: string
}

export type LicenseFeatures = License.Features

export interface LicenseState {
  tier: License.Tier
  features?: License.Features
  expiresAt: string | null
  status: License.Status
  warnings: string[]
  gracePeriodUntil: string | null
  enforced?: boolean
}

export interface EnterpriseState {
  readonly authConfig: EnterpriseAuthConfig
  readonly adminConsoleUrl: string
  readonly tenantId: string
  readonly accessToken: string
  readonly userEmail: string
  readonly userDisplayName: string
  readonly hostname: string
  readonly bootstrap: BootstrapContext
}

export interface EnterpriseEventEmitter {
  onTokenRefreshed(token: string): void
  onConfigUpdated(): void
  onLicenseUpdated(license: LicenseState): void
  onSyncStatusChanged(status: SyncStatus): void
  onReauthRequired(): void
  onSessionExpired(): void
}

export type SyncStatus = "synced" | "syncing" | "error"

export interface EnterpriseGateOptions {
  context: vscode.ExtensionContext
}
