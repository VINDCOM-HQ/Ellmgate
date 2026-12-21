import {
  batch,
  createContext,
  createEffect,
  createMemo,
  createSignal,
  onCleanup,
  onMount,
  useContext,
  type ParentProps,
} from "solid-js"
import {
  APPEARANCE_STORAGE_KEY,
  DEFAULT_APPEARANCE,
  SYSTEM_THEME,
  THEMES,
  applyTheme,
  chooseTheme,
  counterpart,
  readAppearance,
  resolveTheme,
  themeParts,
  upgradeStoredAppearance,
  writeAppearance,
  type Appearance,
  type Mode,
  type Palette,
  type ThemeChoice,
  type ThemeId,
} from "./appearance"

export type ThemeContextValue = {
  readonly choice: () => ThemeChoice
  readonly appearance: () => Appearance
  readonly theme: () => ThemeId
  readonly mode: () => Mode
  readonly palette: () => Palette
  readonly followsSystem: () => boolean
  readonly themes: readonly ThemeId[]
  readonly setTheme: (choice: ThemeChoice) => void
  readonly previewTheme: (choice: ThemeChoice) => void
  readonly toggleMode: () => ThemeId
  readonly resetAppearance: () => void
  readonly commitPreview: () => void
  readonly cancelPreview: () => void
}

const DARK_QUERY = "(prefers-color-scheme: dark)"
const ThemeContext = createContext<ThemeContextValue>()

function browserStorage(): Storage | undefined {
  try {
    return typeof localStorage === "undefined" ? undefined : localStorage
  } catch {
    return undefined
  }
}

function systemPrefersDark(): boolean {
  return (
    typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia(DARK_QUERY).matches
  )
}

export function ThemeProvider(props: ParentProps) {
  upgradeStoredAppearance(browserStorage())
  const [saved, setSaved] = createSignal<Appearance>(readAppearance(browserStorage()))
  const [preview, setPreview] = createSignal<ThemeChoice>()
  const [systemDark, setSystemDark] = createSignal(systemPrefersDark())

  onMount(() => {
    const onStorage = (event: StorageEvent) => {
      const storage = browserStorage()
      if (event.storageArea !== storage || (event.key !== APPEARANCE_STORAGE_KEY && event.key !== null)) return
      setSaved(readAppearance(storage))
    }
    window.addEventListener("storage", onStorage)
    onCleanup(() => window.removeEventListener("storage", onStorage))

    if (typeof window.matchMedia !== "function") return
    const query = window.matchMedia(DARK_QUERY)
    const onChange = () => setSystemDark(query.matches)
    query.addEventListener("change", onChange)
    onCleanup(() => query.removeEventListener("change", onChange))
  })

  const effective = createMemo(() => {
    const pending = preview()
    return pending ? chooseTheme(saved(), pending) : saved()
  })
  const theme = createMemo(() => resolveTheme(effective(), systemDark()))
  const parts = createMemo(() => themeParts(theme()))

  createEffect(() => applyTheme(document.documentElement, theme()))

  const save = (next: Appearance) => {
    batch(() => {
      setSaved(next)
      setPreview(undefined)
    })
    writeAppearance(browserStorage(), next)
  }

  const toggleMode = () => {
    const next = counterpart(resolveTheme(saved(), systemDark()))
    save(chooseTheme(saved(), next))
    return next
  }

  const value: ThemeContextValue = {
    choice: () => saved().theme,
    appearance: saved,
    theme,
    mode: () => parts().mode,
    palette: () => parts().palette,
    followsSystem: () => effective().theme === SYSTEM_THEME,
    themes: THEMES,
    setTheme: (choice) => save(chooseTheme(saved(), choice)),
    previewTheme: (choice) => setPreview(choice),
    toggleMode,
    resetAppearance: () => save(DEFAULT_APPEARANCE),
    commitPreview: () => {
      const pending = preview()
      save(pending ? chooseTheme(saved(), pending) : saved())
    },
    cancelPreview: () => setPreview(undefined),
  }

  return <ThemeContext.Provider value={value}>{props.children}</ThemeContext.Provider>
}

export function useTheme(): ThemeContextValue {
  const context = useContext(ThemeContext)
  if (!context) throw new Error("useTheme must be used within ThemeProvider")
  return context
}
