import {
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
  PALETTES,
  applyAppearance,
  readAppearance,
  resolveMode,
  writeAppearance,
  type Appearance,
  type ColorScheme,
  type Mode,
  type Palette,
} from "./appearance"

export type ThemeContextValue = {
  readonly colorScheme: () => ColorScheme
  readonly palette: () => Palette
  readonly mode: () => Mode
  readonly palettes: readonly Palette[]
  readonly setColorScheme: (scheme: ColorScheme) => void
  readonly setPalette: (palette: Palette) => void
  readonly previewColorScheme: (scheme: ColorScheme) => void
  readonly previewPalette: (palette: Palette) => void
  readonly commitPreview: () => void
  readonly cancelPreview: () => void
}

type Preview = { readonly scheme?: ColorScheme; readonly palette?: Palette }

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
  const [saved, setSaved] = createSignal<Appearance>(readAppearance(browserStorage()))
  const [preview, setPreview] = createSignal<Preview>({})
  const [systemDark, setSystemDark] = createSignal(systemPrefersDark())

  onMount(() => {
    if (typeof window.matchMedia !== "function") return
    const query = window.matchMedia(DARK_QUERY)
    const onChange = () => setSystemDark(query.matches)
    query.addEventListener("change", onChange)
    onCleanup(() => query.removeEventListener("change", onChange))
  })

  const effectiveScheme = createMemo(() => preview().scheme ?? saved().scheme)
  const effectivePalette = createMemo(() => preview().palette ?? saved().palette)
  const mode = createMemo(() => resolveMode(effectiveScheme(), systemDark()))

  createEffect(() => applyAppearance(document.documentElement, mode(), effectivePalette()))

  const save = (next: Appearance) => {
    setSaved(next)
    writeAppearance(browserStorage(), next)
  }

  const value: ThemeContextValue = {
    colorScheme: () => saved().scheme,
    palette: () => saved().palette,
    mode,
    palettes: PALETTES,
    setColorScheme: (scheme) => save({ ...saved(), scheme }),
    setPalette: (palette) => save({ ...saved(), palette }),
    previewColorScheme: (scheme) => setPreview({ ...preview(), scheme }),
    previewPalette: (palette) => setPreview({ ...preview(), palette }),
    commitPreview: () => {
      const pending = preview()
      setPreview({})
      save({ scheme: pending.scheme ?? saved().scheme, palette: pending.palette ?? saved().palette })
    },
    cancelPreview: () => setPreview({}),
  }

  return <ThemeContext.Provider value={value}>{props.children}</ThemeContext.Provider>
}

export function useTheme(): ThemeContextValue {
  const context = useContext(ThemeContext)
  if (!context) throw new Error("useTheme must be used within ThemeProvider")
  return context
}
