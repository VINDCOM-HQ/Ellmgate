import { createEffect, createMemo, onCleanup, onMount } from "solid-js"
import { createStore } from "solid-js/store"
import { defineScopedContext } from "@ellmgate-ai/ui/providers/scoped-context"
import { useModalStack } from "@ellmgate-ai/ui/providers/modal-stack"
import { useLocale } from "@/context/locale/locale"
import { usePreferences } from "@/context/preferences/preferences"
import { StoreScope, createStoredState } from "@/utils/stored-state"
import { chordSignature, eventSignature, formatKeybind, parseKeybind, type KeybindConfig } from "./keybind"
import {
  actionId,
  buildKeymap,
  catalogEntry,
  findCommand,
  firstById,
  upsertCommandRegistration,
  withSuggestions,
  type CommandCatalogItem,
  type CommandOption,
  type CommandRegistration,
  type CommandSource,
} from "./registry"
import { DEFAULT_KEYBINDS } from "./default-keybinds"

export { formatKeybind, matchKeybind, parseKeybind, type Keybind, type KeybindConfig } from "./keybind"
export {
  upsertCommandRegistration,
  type CommandCatalogItem,
  type CommandOption,
  type CommandRegistration,
} from "./registry"

const PALETTE_COMMAND = "palette:show"
const PALETTE_DEFAULT = DEFAULT_KEYBINDS[PALETTE_COMMAND]
const PALETTE_ACTION = "files:find"

const enabledConfig = (config: string | undefined) => (config && config !== "none" ? config : undefined)

function createActions() {
  const dialog = useModalStack()
  const [state, setState] = createStore({ registrations: [] as CommandRegistration[], suspendCount: 0 })
  const prefs = usePreferences()
  const { t } = useLocale()
  const warnedIds = new Set<string>()
  const [catalog, setCatalog, , catalogLoaded] = createStoredState(
    StoreScope.app("command.catalog.v1"),
    createStore({} as Record<string, CommandCatalogItem>),
  )

  const effectiveBinding = (id: string, fallback: KeybindConfig | undefined) =>
    enabledConfig(prefs.keybinds.get(actionId(id)) ?? fallback)

  const paletteConfig = () => prefs.keybinds.get(PALETTE_COMMAND) ?? PALETTE_DEFAULT

  const warnDuplicates = (ids: string[]) => {
    if (!import.meta.env.DEV) return
    ids
      .filter((id) => !warnedIds.has(id))
      .forEach((id) => {
        warnedIds.add(id)
        console.warn(`[command] duplicate command id "${id}" registered; keeping first entry`)
      })
  }

  const uniqueOptions = createMemo(() => {
    const result = firstById(state.registrations.flatMap((entry) => entry.options()))
    warnDuplicates(result.duplicates)
    return result.kept
  })

  createEffect(() => {
    if (catalogLoaded()) uniqueOptions().forEach((option) => setCatalog(actionId(option.id), catalogEntry(option)))
  })

  const catalogOptions = createMemo(() => Object.entries(catalog).map(([id, entry]) => ({ id, ...entry })))

  const resolvedOptions = createMemo(() =>
    withSuggestions(
      uniqueOptions().map((option) => ({ ...option, keybind: effectiveBinding(option.id, option.keybind) })),
      t("run.group.suggested"),
    ),
  )

  const paletteSignatures = createMemo(() => new Set(parseKeybind(paletteConfig()).map(chordSignature)))
  const keymap = createMemo(() => buildKeymap(resolvedOptions()))
  const suspended = () => state.suspendCount > 0

  const trigger = (id: string, source?: CommandSource) => findCommand(resolvedOptions(), id)?.onSelect?.(source)
  const show = () => trigger(PALETTE_ACTION, "palette")

  const handleShortcut = (event: KeyboardEvent) => {
    if (dialog.current || suspended()) return
    const signature = eventSignature(event)
    const opensPalette = paletteSignatures().has(signature)
    const match = opensPalette ? undefined : keymap().get(signature)
    if (!opensPalette && !match) return
    event.preventDefault()
    if (opensPalette) show()
    else match?.onSelect?.("keybind")
  }

  onMount(() => document.addEventListener("keydown", handleShortcut))
  onCleanup(() => document.removeEventListener("keydown", handleShortcut))

  function register(cb: () => CommandOption[]): void
  function register(key: string, cb: () => CommandOption[]): void
  function register(first: string | (() => CommandOption[]), second?: () => CommandOption[]) {
    const source = typeof first === "function" ? first : second
    if (!source) return
    const entry: CommandRegistration = {
      key: typeof first === "string" ? first : undefined,
      options: createMemo(source),
    }
    setState("registrations", (list) => upsertCommandRegistration(list, entry))
    onCleanup(() => setState("registrations", (list) => list.filter((item) => item !== entry)))
  }

  function keybind(id: string) {
    if (id === PALETTE_COMMAND) return formatKeybind(paletteConfig())
    const normalized = actionId(id)
    const live = resolvedOptions().find((option) => actionId(option.id) === normalized)
    if (live?.keybind) return formatKeybind(live.keybind)
    const config = effectiveBinding(normalized, catalog[normalized]?.keybind)
    return config ? formatKeybind(config) : ""
  }

  return {
    register,
    trigger,
    keybind,
    show,
    keybinds: (active: boolean) => setState("suspendCount", (count) => count + (active ? -1 : 1)),
    suspended,
    get catalog() {
      return catalogOptions()
    },
    get options() {
      return resolvedOptions()
    },
  }
}

export const { use: useActions, Provider: ActionsProvider } = defineScopedContext({
  label: "Actions",
  build: createActions,
})
