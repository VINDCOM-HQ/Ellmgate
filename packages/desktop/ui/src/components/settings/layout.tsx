import { Show, type JSX, type ParentProps } from "solid-js"
import { Icon } from "@ellmgate-ai/ui/display/icon"
import { GlyphButton } from "@ellmgate-ai/ui/controls/glyph-button"
import { TextField } from "@ellmgate-ai/ui/controls/text-field"

const PANEL_WIDTH = "max-w-[720px]"
const ROW_DIVIDER = "border-b border-border last:border-none"

export type SettingsPanelProps = ParentProps<{
  heading: string
  intro?: JSX.Element
  actions?: JSX.Element
  toolbar?: JSX.Element
  wide?: boolean
  sticky?: boolean
}>

export function SettingsPanel(props: SettingsPanelProps) {
  const width = () => (props.wide ? "w-full" : PANEL_WIDTH)
  return (
    <section class="flex flex-col h-full overflow-y-auto no-scrollbar px-4 pb-10 sm:px-10">
      <header
        classList={{
          "z-10 pt-6 pb-6": true,
          "sticky top-0 bg-[linear-gradient(to_bottom,var(--card)_calc(100%-24px),transparent)]":
            props.sticky !== false,
        }}
      >
        <div class={`flex flex-col gap-4 ${width()}`}>
          <div class="flex items-start justify-between gap-4">
            <div class="flex flex-col gap-1 min-w-0">
              <h2 class="type-title text-foreground">{props.heading}</h2>
              <Show when={props.intro}>
                <p class="type-body text-muted-foreground">{props.intro}</p>
              </Show>
            </div>
            {props.actions}
          </div>
          {props.toolbar}
        </div>
      </header>
      <div class={`flex flex-col gap-8 ${width()}`}>{props.children}</div>
    </section>
  )
}

export function SettingsGroup(props: ParentProps<{ heading: JSX.Element }>) {
  return (
    <div class="flex flex-col gap-1">
      <h3 class="flex items-center gap-2 pb-2 type-label text-foreground">{props.heading}</h3>
      <div class="rounded-lg bg-raised px-4">{props.children}</div>
    </div>
  )
}

export function SettingsRow(props: ParentProps<{ title: JSX.Element; description?: JSX.Element }>) {
  return (
    <div class={`flex flex-wrap items-center justify-between gap-4 py-3 ${ROW_DIVIDER}`}>
      <div class="flex flex-col gap-0.5 min-w-0">
        <span class="type-label text-foreground truncate">{props.title}</span>
        <Show when={props.description}>
          <span class="type-body-sm text-muted-foreground">{props.description}</span>
        </Show>
      </div>
      <div class="shrink-0">{props.children}</div>
    </div>
  )
}

export function SettingsSearch(props: { value: string; placeholder: string; onInput: (value: string) => void }) {
  return (
    <div class="flex items-center gap-2 h-9 px-3 rounded-lg bg-inset">
      <Icon name="magnifying-glass" class="shrink-0 text-subtle-foreground" />
      <TextField
        quiet
        type="text"
        class="flex-1"
        value={props.value}
        placeholder={props.placeholder}
        onChange={props.onInput}
        spellcheck={false}
        autocorrect="off"
        autocomplete="off"
        autocapitalize="off"
      />
      <Show when={props.value}>
        <GlyphButton glyph="circle-x" look="quiet" onClick={() => props.onInput("")} />
      </Show>
    </div>
  )
}

export function SettingsNotice(props: { message: JSX.Element; query?: string }) {
  return (
    <div class="flex flex-col items-center justify-center gap-1 py-12 text-center">
      <span class="type-body text-muted-foreground">{props.message}</span>
      <Show when={props.query}>{(query) => <span class="type-body text-foreground">"{query()}"</span>}</Show>
    </div>
  )
}
