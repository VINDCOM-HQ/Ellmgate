export type BotHostViewData = {
  readonly branding?: { readonly appName?: string }
}

type BotHostPageProps = { data: BotHostViewData }

export type BotHostViewPropsMap = {
  overview: BotHostPageProps
  connections: BotHostPageProps
  "discord-callback": BotHostPageProps
}

export type BotHostViewKey = keyof BotHostViewPropsMap

export type BotHostViewProps<K extends BotHostViewKey> = BotHostViewPropsMap[K]
