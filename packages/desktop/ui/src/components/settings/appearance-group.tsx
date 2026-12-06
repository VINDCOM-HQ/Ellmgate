import { createMemo } from "solid-js"
import { Select } from "@ellmgate-ai/ui/controls/select"
import { useTheme } from "@ellmgate-ai/ui/theme"
import { useLocale } from "@/context/locale/locale"
import { monoFontFamily, usePreferences } from "@/context/preferences/preferences"
import { SettingsGroup, SettingsRow } from "./layout"
import { COLOR_SCHEMES, FONT_SAMPLE, MONO_FONTS, colorSchemeLabelKey, findBy } from "./general-options"
import { SELECT_LOOK, useRowCopy, type RowCopyKey } from "./setting-rows"

const FONTS = [...MONO_FONTS]

type Choice<V extends string> = { value: V; name: string }

function PreviewSelect<V extends string>(props: {
  copy: RowCopyKey
  action: string
  choices: Choice<V>[]
  selected: V
  onChoose: (value: V) => void
  onPreview?: (value: V) => void
  onEndPreview?: () => void
}) {
  const copy = useRowCopy()
  const preview = (choice: Choice<V> | undefined) => {
    if (!choice || !props.onPreview) return undefined
    props.onPreview(choice.value)
    return props.onEndPreview
  }
  return (
    <SettingsRow {...copy(props.copy)}>
      <Select
        {...SELECT_LOOK}
        data-action={props.action}
        options={props.choices}
        selected={findBy(props.choices, (choice) => choice.value, props.selected)}
        keyOf={(choice) => choice.value}
        textOf={(choice) => choice.name}
        onChoose={(choice) => choice && props.onChoose(choice.value)}
        onPreview={preview}
      />
    </SettingsRow>
  )
}

function FontRow() {
  const copy = useRowCopy()
  const { t } = useLocale()
  const { appearance } = usePreferences()
  return (
    <SettingsRow {...copy("preferences.row.font")}>
      <Select
        {...SELECT_LOOK}
        data-action="settings-font"
        options={FONTS}
        selected={findBy(FONTS, (option) => option.value, appearance.font())}
        keyOf={(option) => option.value}
        textOf={(option) => t(option.label)}
        onChoose={(option) => option && appearance.setFont(option.value)}
        anchorStyle={{ "min-width": "180px", "font-family": monoFontFamily(appearance.font()) }}
        optionView={(option) => (
          <span style={{ "font-family": monoFontFamily(option?.value) }}>{option ? t(option.label) : ""}</span>
        )}
      />
    </SettingsRow>
  )
}

export function AppearanceGroup() {
  const display = useTheme()
  const lang = useLocale()
  const { t } = lang
  const locales = createMemo(() => lang.locales.map((value) => ({ value, name: lang.label(value) })))
  const schemes = createMemo(() => COLOR_SCHEMES.map((value) => ({ value, name: t(colorSchemeLabelKey(value)) })))
  const palettes = createMemo(() => display.palettes.map((value) => ({ value, name: t(`appearance.accent.${value}`) })))
  const endPreview = () => display.cancelPreview()

  return (
    <SettingsGroup heading={t("preferences.general.lookHeading")}>
      <PreviewSelect
        copy="preferences.row.language"
        action="settings-language"
        choices={locales()}
        selected={lang.locale()}
        onChoose={(value) => lang.setLocale(value)}
      />
      <PreviewSelect
        copy="preferences.row.scheme"
        action="settings-color-scheme"
        choices={schemes()}
        selected={display.colorScheme()}
        onChoose={(value) => display.setColorScheme(value)}
        onPreview={(value) => display.previewColorScheme(value)}
        onEndPreview={endPreview}
      />
      <PreviewSelect
        copy="preferences.row.accent"
        action="settings-theme"
        choices={palettes()}
        selected={display.palette()}
        onChoose={(value) => display.setPalette(value)}
        onPreview={(value) => display.previewPalette(value)}
        onEndPreview={endPreview}
      />
      <FontRow />
      <div class="py-3 border-t border-border">
        <pre class="overflow-x-auto px-3 py-2 rounded-md bg-inset type-code-sm text-muted-foreground">
          {FONT_SAMPLE}
        </pre>
      </div>
    </SettingsGroup>
  )
}
