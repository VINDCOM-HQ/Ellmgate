import type { Component } from "svelte"

export type ConsoleViewProps = Record<string, unknown>

export type ConsoleViewPropsMap = Record<string, ConsoleViewProps>

export type ConsoleViewModule<P extends ConsoleViewProps> = { readonly default: Component<P> }

export type ConsoleViewRegistry<M extends ConsoleViewPropsMap> = {
  readonly [K in keyof M]: () => Promise<ConsoleViewModule<M[K]>>
}
