import type { Component } from "solid-js"

export type WebuiPersonaPermissionValue = string | Readonly<Record<string, string>>

export type WebuiPersonaPermission = Readonly<Record<string, WebuiPersonaPermissionValue>>

export type WebuiGatewayRequest = {
  readonly method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE"
  readonly body?: string
  readonly signal?: AbortSignal
}

export interface WebuiGatewayFailure {
  readonly status: number
}

export interface WebuiEnterprisePageHost {
  config(): Readonly<Record<string, unknown>> | undefined
  gatewayJson(path: string, request?: WebuiGatewayRequest): Promise<unknown>
  navigate(path: string): void
}

export interface WebuiEnterpriseHost extends WebuiEnterprisePageHost {
  selectedSessionId(): string | null
  personaPermission(): WebuiPersonaPermission | undefined
  prefsScope(): string
}

export type WebuiEnterpriseRoute = {
  readonly path: string
  readonly component: Component<{ readonly host: WebuiEnterprisePageHost }>
}

export type WebuiEnterpriseSidebarLink = {
  readonly id: string
  readonly label: string
  readonly path: string
  readonly Icon: Component<{ readonly class?: string }>
  visible(host: WebuiEnterpriseHost): boolean
}

export type WebuiComposerToolsSectionProps = {
  readonly host: WebuiEnterpriseHost
  readonly disabled: () => boolean
}

export type WebuiComposerIndicatorProps = {
  readonly host: WebuiEnterpriseHost
}

export interface WebuiEnterpriseExtension {
  readonly routes: readonly WebuiEnterpriseRoute[]
  readonly ComposerToolsSection: Component<WebuiComposerToolsSectionProps>
  readonly ComposerIndicator: Component<WebuiComposerIndicatorProps>
  readonly sidebarLinks: readonly WebuiEnterpriseSidebarLink[]
  toolPreferences(host: WebuiEnterpriseHost): Readonly<Record<string, boolean>>
}

export interface WebuiEnterpriseExtensionModule {
  readonly webuiEnterpriseExtension: WebuiEnterpriseExtension
}
