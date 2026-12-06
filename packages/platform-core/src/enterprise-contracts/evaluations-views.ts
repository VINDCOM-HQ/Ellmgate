export type EvaluationsViewData = {
  readonly branding?: { readonly appName?: string }
  readonly permissionFlags?: Readonly<Record<string, boolean>>
}

type EvaluationsPageProps = { data: EvaluationsViewData }

export type EvaluationsViewPropsMap = {
  overview: EvaluationsPageProps
  run: EvaluationsPageProps
}

export type EvaluationsViewKey = keyof EvaluationsViewPropsMap

export type EvaluationsViewProps<K extends EvaluationsViewKey> = EvaluationsViewPropsMap[K]
