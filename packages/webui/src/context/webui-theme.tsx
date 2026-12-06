import type { ParentProps } from "solid-js"
import { createContext, useContext } from "solid-js"
import { createEffect, createSignal, onCleanup } from "solid-js"
import type { WebuiThemeId } from "@/utils/webui-theme"
import { persistWebuiTheme, readWebuiTheme, restoreWebuiThemeFromStorage } from "@/utils/webui-theme"

export type WebuiThemeContextValue = {
  theme: () => WebuiThemeId
  setTheme: (theme: WebuiThemeId) => void
}

const WebuiThemeContext = createContext<WebuiThemeContextValue>()

export function WebuiThemeProvider(props: ParentProps) {
  const initial = readWebuiTheme()
  if (typeof document !== "undefined") {
    restoreWebuiThemeFromStorage()
  }
  const [theme, setThemeSignal] = createSignal<WebuiThemeId>(initial)

  function setTheme(next: WebuiThemeId) {
    persistWebuiTheme(next)
    setThemeSignal(next)
  }

  createEffect(() => {
    const next = theme()
    document.documentElement.dataset.webuiTheme = next
    document.documentElement.classList.toggle("dark", next === "dark" || next === "dim")
  })

  onCleanup(() => {
    document.documentElement.removeAttribute("data-webui-theme")
  })

  return <WebuiThemeContext.Provider value={{ theme, setTheme }}>{props.children}</WebuiThemeContext.Provider>
}

export function useWebuiTheme(): WebuiThemeContextValue {
  const ctx = useContext(WebuiThemeContext)
  if (!ctx) {
    throw new Error("useWebuiTheme must be used within WebuiThemeProvider")
  }
  return ctx
}
