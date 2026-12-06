import { createStore, produce, reconcile } from "solid-js/store"
import { createEffect, createMemo } from "solid-js"
import { defineScopedContext } from "@ellmgate-ai/ui/providers/scoped-context"
import { createStoredState } from "@/utils/stored-state"
import { resolveTone } from "@/utils/chime-tones"
import { DEFAULT_PREFERENCES, fontVariables, type Preferences } from "./defaults"

export { monoFontFamily } from "./defaults"
export type { AlertToggles, Preferences, ChimeTones } from "./defaults"

type Section = Exclude<keyof Preferences, "keybinds">

function createPreferences() {
  const [store, setStore, , ready] = createStoredState(
    { key: "settings.v3" },
    createStore<Preferences>(structuredClone(DEFAULT_PREFERENCES)),
  )

  function option<S extends Section, K extends keyof Preferences[S]>(section: S, key: K) {
    const value = createMemo(() => store[section]?.[key] ?? DEFAULT_PREFERENCES[section][key])
    const update = (next: Preferences[S][K]) =>
      setStore(
        produce((draft) => {
          draft[section] = { ...draft[section], [key]: next }
        }),
      )
    return [value, update] as const
  }

  createEffect(() => {
    if (typeof document === "undefined") return
    const style = document.documentElement.style
    for (const [name, value] of Object.entries(fontVariables(store.appearance?.font))) style.setProperty(name, value)
  })

  const [autoSave, setAutoSave] = option("general", "autoSave")
  const [releaseNotes, setReleaseNotes] = option("general", "releaseNotes")
  const [startup, setStartup] = option("updates", "startup")
  const [alwaysOnTop, setAlwaysOnTop] = option("desktop", "alwaysOnTop")
  const [fontSize, setFontSize] = option("appearance", "fontSize")
  const [font, setFont] = option("appearance", "font")
  const [notifyAgent, setNotifyAgent] = option("notifications", "agent")
  const [notifyPermissions, setNotifyPermissions] = option("notifications", "permissions")
  const [notifyErrors, setNotifyErrors] = option("notifications", "errors")
  const [savedAgentSound, setSoundAgent] = option("sounds", "agent")
  const [savedPermissionsSound, setSoundPermissions] = option("sounds", "permissions")
  const [savedErrorsSound, setSoundErrors] = option("sounds", "errors")
  const soundAgent = createMemo(() => resolveTone(savedAgentSound(), DEFAULT_PREFERENCES.sounds.agent))
  const soundPermissions = createMemo(() =>
    resolveTone(savedPermissionsSound(), DEFAULT_PREFERENCES.sounds.permissions),
  )
  const soundErrors = createMemo(() => resolveTone(savedErrorsSound(), DEFAULT_PREFERENCES.sounds.errors))

  return {
    ready,
    get current() {
      return store
    },
    general: { autoSave, setAutoSave, releaseNotes, setReleaseNotes },
    updates: { startup, setStartup },
    desktop: { alwaysOnTop, setAlwaysOnTop },
    appearance: { fontSize, setFontSize, font, setFont },
    keybinds: {
      get: (action: string) => store.keybinds?.[action],
      set: (action: string, keybind: string) => setStore("keybinds", action, keybind),
      reset: (action: string) =>
        setStore(
          "keybinds",
          produce((draft) => {
            delete draft[action]
          }),
        ),
      resetAll: () => setStore("keybinds", reconcile({})),
    },
    notifications: {
      agent: notifyAgent,
      setAgent: setNotifyAgent,
      permissions: notifyPermissions,
      setPermissions: setNotifyPermissions,
      errors: notifyErrors,
      setErrors: setNotifyErrors,
    },
    sounds: {
      agent: soundAgent,
      setAgent: setSoundAgent,
      permissions: soundPermissions,
      setPermissions: setSoundPermissions,
      errors: soundErrors,
      setErrors: setSoundErrors,
    },
  }
}

export const { use: usePreferences, Provider: PreferencesProvider } = defineScopedContext({
  label: "Preferences",
  build: createPreferences,
})
