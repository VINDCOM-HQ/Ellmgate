import { createContext, createMemo, type JSX, type ParentProps, Show, useContext } from "solid-js"

export function readinessOf(value: unknown): boolean {
  if (value === null || (typeof value !== "object" && typeof value !== "function")) return true
  if (!("ready" in value)) return true
  const ready: unknown = value.ready
  if (ready === undefined) return true
  return Boolean(typeof ready === "function" ? ready() : ready)
}

export type ScopedContextSpec<T, Props extends object> = {
  readonly label: string
  readonly build: ((input: Props) => T) | (() => T)
  readonly holdUntilReady?: boolean
}

export type ScopedContext<T, Props extends object> = {
  readonly Provider: (props: ParentProps<Props>) => JSX.Element
  readonly use: () => T
  readonly useMaybe: () => T | undefined
}

export function defineScopedContext<T, Props extends object>(
  spec: ScopedContextSpec<T, Props>,
): ScopedContext<T, Props> {
  const Scope = createContext<T>()
  const holds = spec.holdUntilReady !== false

  const Provider = (props: ParentProps<Props>) => {
    const value = spec.build(props)
    const ready = createMemo(() => !holds || readinessOf(value))
    return (
      <Show when={ready()}>
        <Scope.Provider value={value}>{props.children}</Scope.Provider>
      </Show>
    )
  }

  const use = () => {
    const value = useContext(Scope)
    if (value === undefined) throw new Error(`${spec.label} is only available inside its provider`)
    return value
  }

  return { Provider, use, useMaybe: () => useContext(Scope) }
}
