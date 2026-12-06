export type ObservabilityViewData = {
  readonly branding?: { readonly appName?: string }
  readonly permissionFlags?: Readonly<Record<string, boolean>>
}

type ObservabilityPageProps = { data: ObservabilityViewData }

export type ObservabilityViewPropsMap = {
  sessions: ObservabilityPageProps
  session: ObservabilityPageProps
  explore: ObservabilityPageProps
  logs: ObservabilityPageProps
  alerts: ObservabilityPageProps
  trace: Record<string, never>
  retention: Record<string, never>
}

export type ObservabilityViewKey = keyof ObservabilityViewPropsMap

export type ObservabilityViewProps<K extends ObservabilityViewKey> = ObservabilityViewPropsMap[K]
