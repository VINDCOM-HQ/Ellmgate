import type { FeatureAccess } from "../schemas/license-access"

export type SecurityViewData = {
  readonly licenseFeatureAccess?: Readonly<Record<string, FeatureAccess>>
  readonly branding?: { readonly appName?: string }
}

export type SecurityViewPropsMap = {
  settings: { data: SecurityViewData }
}

export type SecurityViewKey = keyof SecurityViewPropsMap

export type SecurityViewProps<K extends SecurityViewKey> = SecurityViewPropsMap[K]
