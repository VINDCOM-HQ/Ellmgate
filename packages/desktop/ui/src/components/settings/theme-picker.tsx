import { For, Show, type JSX } from "solid-js"
import { Icon } from "@ellmgate-ai/ui/display/icon"
import {
  MODES,
  THEMES,
  THEME_CHOICES,
  themeParts,
  useTheme,
  type Mode,
  type ThemeChoice,
  type ThemeId,
} from "@ellmgate-ai/ui/theme"
import { useLocale } from "@/context/locale/locale"
import { modeLabel, paletteLabel, themeLabel } from "@/pages/shell/appearance-controls"
import { nextChoice } from "./theme-picker-keys"
import "./theme-picker.css"

function Swatch(props: { theme: ThemeId; class?: string }) {
  const parts = () => themeParts(props.theme)
  return (
    <span
      aria-hidden="true"
      data-slot="theme-swatch"
      data-ellmgate-theme={parts().mode}
      data-palette={parts().palette}
      class={props.class}
    >
      <span data-slot="theme-swatch-frame">
        <span data-slot="theme-swatch-trace" />
        <span data-slot="theme-swatch-nav" />
        <span data-slot="theme-swatch-nav" />
      </span>
      <span data-slot="theme-swatch-ground">
        <span data-slot="theme-swatch-line" />
        <span data-slot="theme-swatch-line" data-short />
        <span data-slot="theme-swatch-panel">
          <span data-slot="theme-swatch-pill" />
        </span>
      </span>
    </span>
  )
}

export function ThemePicker(props: { labelledBy: string; describedBy: string }) {
  const theme = useTheme()
  const { t } = useLocale()
  const buttons = new Map<ThemeChoice, HTMLButtonElement>()

  const choose = (choice: ThemeChoice) => {
    theme.setTheme(choice)
    buttons.get(choice)?.focus()
  }

  const onKeyDown = (event: KeyboardEvent, choice: ThemeChoice) => {
    const next = nextChoice(THEME_CHOICES, choice, event.key)
    if (!next) return
    event.preventDefault()
    choose(next)
  }

  const Card = (cardProps: { choice: ThemeChoice; children: JSX.Element; name: string; hint?: string }) => {
    const checked = () => theme.choice() === cardProps.choice
    return (
      <button
        type="button"
        role="radio"
        data-slot="theme-card"
        data-theme-choice={cardProps.choice}
        aria-checked={checked()}
        aria-label={themeLabel(t, cardProps.choice)}
        tabIndex={checked() ? 0 : -1}
        ref={(element) => buttons.set(cardProps.choice, element)}
        onClick={() => choose(cardProps.choice)}
        onKeyDown={(event) => onKeyDown(event, cardProps.choice)}
      >
        {cardProps.children}
        <span data-slot="theme-card-caption">
          <span data-slot="theme-card-name">{cardProps.name}</span>
          <Show when={cardProps.hint}>
            <span data-slot="theme-card-hint">{cardProps.hint}</span>
          </Show>
        </span>
        <span data-slot="theme-card-check" aria-hidden="true">
          <Icon name="check-small" size="sm" />
        </span>
      </button>
    )
  }

  const pairHint = () =>
    t("preferences.theme.systemPair", {
      light: themeLabel(t, theme.appearance().light),
      dark: themeLabel(t, theme.appearance().dark),
    })

  const themesIn = (mode: Mode) => THEMES.filter((id) => themeParts(id).mode === mode)

  return (
    <div
      role="radiogroup"
      data-component="theme-picker"
      data-action="settings-theme"
      aria-labelledby={props.labelledBy}
      aria-describedby={props.describedBy}
    >
      <div data-slot="theme-picker-system">
        <Card choice="system" name={t("appearance.schemes.system")} hint={pairHint()}>
          <span data-slot="theme-swatch-pair">
            <Swatch theme={theme.appearance().light} />
            <Swatch theme={theme.appearance().dark} />
            <span data-slot="theme-swatch-badge">
              <Icon name="sun-moon" size="sm" />
            </span>
          </span>
        </Card>
      </div>
      <For each={MODES}>
        {(mode) => (
          <div data-slot="theme-picker-group">
            <span data-slot="theme-picker-heading" aria-hidden="true">
              {modeLabel(t, mode)}
            </span>
            <div data-slot="theme-picker-grid">
              <For each={themesIn(mode)}>
                {(id) => (
                  <Card choice={id} name={paletteLabel(t, themeParts(id).palette)}>
                    <Swatch theme={id} />
                  </Card>
                )}
              </For>
            </div>
          </div>
        )}
      </For>
    </div>
  )
}
