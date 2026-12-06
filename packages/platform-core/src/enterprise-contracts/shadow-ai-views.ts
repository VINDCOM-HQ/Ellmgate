import type { FeatureAccess } from "../schemas/license-access"

export type ShadowAiViewData = {
  readonly licenseFeatureAccess?: Readonly<Record<string, FeatureAccess>>
  readonly branding?: { readonly appName?: string }
  readonly permissionFlags?: Readonly<Record<string, boolean>>
}

export type ShadowAiViewPropsMap = {
  discovery: { data: ShadowAiViewData }
}

export type ShadowAiViewKey = keyof ShadowAiViewPropsMap

export type ShadowAiViewProps<K extends ShadowAiViewKey> = ShadowAiViewPropsMap[K]
