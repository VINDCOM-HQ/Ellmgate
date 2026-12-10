import { For, Show, createMemo, createSignal, type Component } from "solid-js"
import { Button } from "@ellmgate-ai/ui/controls/button"
import { showToast } from "@ellmgate-ai/ui/feedback/toast"
import { formatKeybind, parseKeybind, useActions } from "@/context/actions/actions"
import { useLocale } from "@/context/locale/locale"
import { usePreferences } from "@/context/preferences/preferences"
import { SettingsGroup, SettingsNotice, SettingsPanel, SettingsSearch } from "@/components/settings/layout"
import { useKeybindRecorder } from "@/components/settings/keybind-recorder"
import { ShortcutRow } from "@/components/settings/shortcut-row"
import {
  buildUsage,
  captureKeybind,
  chordSignatures,
  collectEntries,
  conflictingTitles,
  hasAnyIds,
  hasOverrides,
  idsInSection,
  isClearingKey,
  nonEmptySections,
  resolveKeybind,
  searchEntries,
  sectionLabelKey,
  type KeybindSection,
} from "@/components/settings/keybinds"

const isMacPlatform = () => typeof navigator === "object" && /(Mac|iPod|iPhone|iPad)/.test(navigator.platform)

const chordsOf = (binding: string | undefined) => (binding ? chordSignatures(parseKeybind(binding)) : [])

function useShortcutCatalog() {
  const registry = useActions()
  const lang = useLocale()
  const prefs = usePreferences()
  const overrides = () => prefs.current.keybinds as Record<string, string | undefined> | undefined

  const entries = createMemo(() => {
    lang.locale()
    return collectEntries({
      paletteTitle: lang.t("run.paletteShow"),
      sources: [registry.catalog, registry.options],
      overrides: overrides(),
    })
  })

  const bindingOf = (id: string) =>
    resolveKeybind({
      id,
      custom: prefs.keybinds.get(id),
      live: registry.options.find((option) => option.id === id)?.keybind,
      catalog: registry.catalog.find((item) => item.id === id)?.keybind,
    })

  const usage = createMemo(() =>
    buildUsage(entries().map(({ id, title }) => ({ entry: { id, title }, signatures: chordsOf(bindingOf(id)) }))),
  )

  const titleOf = (id: string) => entries().find((entry) => entry.id === id)?.title ?? ""

  return { entries, usage, titleOf, overrides }
}

export const ShortcutsTab: Component = () => {
  const registry = useActions()
  const { t } = useLocale()
  const prefs = usePreferences()
  const catalog = useShortcutCatalog()
  const [filter, setFilter] = createSignal("")

  const save = (id: string, binding: string) => {
    prefs.keybinds.set(id, binding)
    recorder.stop()
  }

  const onRecordedKey = (id: string, event: KeyboardEvent) => {
    if (event.key === "Escape") return recorder.stop()
    if (isClearingKey(event)) return save(id, "none")
    const chord = captureKeybind(event, isMacPlatform())
    if (!chord) return
    const clashes = conflictingTitles(catalog.usage(), chordsOf(chord), id)
    if (clashes.length === 0) return save(id, chord)
    showToast({
      title: t("preferences.keys.clash"),
      description: t("preferences.keys.clashBody", {
        keybind: formatKeybind(chord),
        titles: clashes.join(", "),
      }),
    })
  }

  const recorder = useKeybindRecorder({
    setShortcutsActive: (active) => registry.keybinds(active),
    onKey: onRecordedKey,
  })

  const sections = createMemo(() => searchEntries(catalog.entries(), filter(), (id) => registry.keybind(id) || ""))
  const visibleSections = createMemo(() => nonEmptySections(sections()))
  const idsIn = (section: KeybindSection) => idsInSection(sections(), section)

  const resetAll = () => {
    recorder.stop()
    prefs.keybinds.resetAll()
    showToast({
      title: t("preferences.keys.resetDone"),
      description: t("preferences.keys.resetBody"),
    })
  }

  const resetButton = (
    <Button size="sm" look="outlined" disabled={!hasOverrides(catalog.overrides())} onClick={resetAll}>
      {t("preferences.keys.reset")}
    </Button>
  )

  return (
    <SettingsPanel
      heading={t("preferences.keys.heading")}
      actions={resetButton}
      toolbar={<SettingsSearch value={filter()} placeholder={t("preferences.keys.filter")} onInput={setFilter} />}
    >
      <For each={visibleSections()}>
        {(section) => (
          <SettingsGroup heading={t(sectionLabelKey(section))}>
            <For each={idsIn(section)}>
              {(id) => (
                <ShortcutRow
                  id={id}
                  title={catalog.titleOf(id)}
                  recording={recorder.target() === id}
                  current={registry.keybind(id) || t("preferences.keys.none")}
                  prompt={t("preferences.keys.listening")}
                  onToggle={() => recorder.toggle(id)}
                />
              )}
            </For>
          </SettingsGroup>
        )}
      </For>
      <Show when={filter() && !hasAnyIds(sections())}>
        <SettingsNotice message={t("preferences.keys.noMatch")} query={filter()} />
      </Show>
    </SettingsPanel>
  )
}
