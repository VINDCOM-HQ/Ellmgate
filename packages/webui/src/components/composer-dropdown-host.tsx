import { createContext, useContext, type Accessor, type ParentProps } from "solid-js"

type ComposerDropdownHostContextValue = {
  host: Accessor<HTMLElement | undefined>
}

const ComposerDropdownHostContext = createContext<ComposerDropdownHostContextValue>()

export function ComposerDropdownHost(props: ParentProps) {
  let hostEl: HTMLDivElement | undefined
  const host: Accessor<HTMLElement | undefined> = () => hostEl

  return (
    <ComposerDropdownHostContext.Provider value={{ host }}>
      <div ref={(el) => (hostEl = el ?? undefined)} class="relative min-w-0 shrink-0">
        {props.children}
      </div>
    </ComposerDropdownHostContext.Provider>
  )
}

export function useComposerDropdownHost(): ComposerDropdownHostContextValue | undefined {
  return useContext(ComposerDropdownHostContext)
}
