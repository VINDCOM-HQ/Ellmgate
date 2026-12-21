import { createMemo, createUniqueId, type Component } from "solid-js"
import { Button } from "@ellmgate-ai/ui/controls/button"
import { Select } from "@ellmgate-ai/ui/controls/select"
import { DEFAULT_APPEARANCE, useTheme } from "@ellmgate-ai/ui/theme"
import { useLocale } from "@/context/locale/locale"
import { appFontFamily, usePreferences } from "@/context/preferences/preferences"
import { SettingsGroup, SettingsPanel, SettingsRow } from "./layout"
import { APP_FONTS, findBy } from "./general-options"
import { SELECT_LOOK, useRowCopy } from "./setting-rows"
import { ThemePicker } from "./theme-picker"

const FONTS = [...APP_FONTS]

export function LanguageRow() {
  const copy = useRowCopy()
  const lang = useLocale()
  const labelId = createUniqueId()
  const descriptionId = labelId + "-description"
  const locales = createMemo(() => lang.locales.map((value) => ({ value, name: lang.label(value) })))
  return (
    <SettingsRow {...copy("preferences.row.language")} labelId={labelId} descriptionId={descriptionId}>
      <Select
        {...SELECT_LOOK}
        data-action="settings-language"
        aria-labelledby={labelId}
        aria-describedby={descriptionId}
        options={locales()}
        selected={findBy(locales(), (choice) => choice.value, lang.locale())}
        keyOf={(choice) => choice.value}
        textOf={(choice) => choice.name}
        onChoose={(choice) => choice && lang.setLocale(choice.value)}
      />
    </SettingsRow>
  )
}

function ThemeRow() {
  const copy = useRowCopy()
  const { t } = useLocale()
  const labelId = createUniqueId()
  const descriptionId = labelId + "-description"
  const row = copy("preferences.row.theme")
  return (
    <SettingsRow
      {...row}
      details={{ label: row.title, body: t("preferences.row.theme.details") }}
      labelId={labelId}
      descriptionId={descriptionId}
      stacked
    >
      <ThemePicker labelledBy={labelId} describedBy={descriptionId} />
    </SettingsRow>
  )
}

function FontRow() {
  const copy = useRowCopy()
  const { t } = useLocale()
  const { appearance } = usePreferences()
  const labelId = createUniqueId()
  const descriptionId = labelId + "-description"
  return (
    <SettingsRow {...copy("preferences.row.font")} labelId={labelId} descriptionId={descriptionId}>
      <Select
        {...SELECT_LOOK}
        data-action="settings-font"
        aria-labelledby={labelId}
        aria-describedby={descriptionId}
        options={FONTS}
        selected={findBy(FONTS, (option) => option.value, appearance.appFont())}
        keyOf={(option) => option.value}
        textOf={(option) => t(option.label)}
        onChoose={(option) => option && appearance.setAppFont(option.value)}
        anchorStyle={{ "min-width": "180px", "font-family": appFontFamily(appearance.appFont()) }}
        optionView={(option) => (
          <span style={{ "font-family": appFontFamily(option?.value) }}>{option ? t(option.label) : ""}</span>
        )}
      />
    </SettingsRow>
  )
}

export const AppearanceTab: Component = () => {
  const display = useTheme()
  const { t } = useLocale()
  const themeChanged = () => {
    const saved = display.appearance()
    return (
      saved.theme !== DEFAULT_APPEARANCE.theme ||
      saved.light !== DEFAULT_APPEARANCE.light ||
      saved.dark !== DEFAULT_APPEARANCE.dark
    )
  }

  return (
    <SettingsPanel
      class="settings-section"
      heading={t("preferences.general.lookHeading")}
      actions={
        <Button look="quiet" size="sm" disabled={!themeChanged()} onClick={display.resetAppearance}>
          {t("preferences.row.accent.reset")}
        </Button>
      }
      wide
    >
      <SettingsGroup>
        <ThemeRow />
        <FontRow />
      </SettingsGroup>
    </SettingsPanel>
  )
}
