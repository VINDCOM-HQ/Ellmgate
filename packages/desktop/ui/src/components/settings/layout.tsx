import { Show, createSignal, createUniqueId, type JSX, type ParentProps } from "solid-js"
import { Icon } from "@ellmgate-ai/ui/display/icon"
import { GlyphButton } from "@ellmgate-ai/ui/controls/glyph-button"
import { TextField } from "@ellmgate-ai/ui/controls/text-field"
import { useLocale } from "@/context/locale/locale"

const PANEL_WIDTH = "max-w-[720px]"
const ROW_DIVIDER = "border-b border-border last:border-none"
const SCROLL_AREA =
  "settings-panel flex flex-col h-full overflow-y-auto px-6 pb-8 sm:px-8 [scrollbar-width:thin] [scrollbar-color:var(--border)_transparent]"

export type SettingsPanelProps = ParentProps<{
  heading: string
  class?: string
  intro?: JSX.Element
  actions?: JSX.Element
  toolbar?: JSX.Element
  wide?: boolean
  sticky?: boolean
}>

export function SettingsPanel(props: SettingsPanelProps) {
  const width = () => (props.wide ? "w-full" : PANEL_WIDTH)
  return (
    <section class={[SCROLL_AREA, props.class].filter(Boolean).join(" ")}>
      <header
        classList={{
          "z-10 -mx-6 px-6 pt-6 pb-5 sm:-mx-8 sm:px-8": true,
          "sticky top-0 bg-[linear-gradient(to_bottom,var(--popover)_calc(100%-16px),transparent)]":
            props.sticky !== false,
        }}
      >
        <div class={`flex flex-col gap-4 ${width()}`}>
          <div class="flex items-start justify-between gap-4 pr-10">
            <div class="flex flex-col gap-1 min-w-0">
              <h2 class="type-heading text-foreground">{props.heading}</h2>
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

export function SettingsGroup(props: ParentProps<{ heading?: JSX.Element; action?: JSX.Element }>) {
  return (
    <div class="flex flex-col gap-1">
      <Show when={props.heading || props.action}>
        <div class="flex flex-wrap items-center justify-between gap-x-2 pb-2">
          <h3 class="flex items-center gap-2 type-label text-foreground">{props.heading}</h3>
          {props.action}
        </div>
      </Show>
      <div class="settings-group-surface rounded-lg bg-raised px-4">{props.children}</div>
    </div>
  )
}

export type SettingsRowDetails = { readonly label: string; readonly body: JSX.Element }

function LearnMore(props: { details: SettingsRowDetails }) {
  const { t } = useLocale()
  const [open, setOpen] = createSignal(false)
  const panelId = createUniqueId()
  return (
    <>
      <button
        type="button"
        data-slot="settings-learn-more"
        class="settings-learn-more self-start type-body-sm"
        aria-expanded={open()}
        aria-controls={panelId}
        aria-label={t("preferences.row.learnMoreLabel", { label: props.details.label })}
        onClick={() => setOpen(!open())}
      >
        {t("preferences.row.learnMore")}
        <Icon name="chevron-down" size="sm" />
      </button>
      <p id={panelId} data-slot="settings-details" class="settings-details type-body-sm" hidden={!open()}>
        {props.details.body}
      </p>
    </>
  )
}

export function SettingsRow(
  props: ParentProps<{
    title: JSX.Element
    description?: JSX.Element
    details?: SettingsRowDetails
    labelId?: string
    descriptionId?: string
    stacked?: boolean
  }>,
) {
  return (
    <div
      data-slot="settings-row"
      class={`flex gap-x-4 gap-y-3 py-3.5 ${ROW_DIVIDER}`}
      classList={{
        "flex-col": props.stacked,
        "flex-wrap items-center justify-between": !props.stacked,
      }}
    >
      <div class="flex flex-col gap-0.5 min-w-0 max-w-[52ch]">
        <span id={props.labelId} class="type-label text-foreground truncate">
          {props.title}
        </span>
        <Show when={props.description}>
          <span id={props.descriptionId} class="type-body-sm text-muted-foreground">
            {props.description}
          </span>
        </Show>
        <Show when={props.details}>{(details) => <LearnMore details={details()} />}</Show>
      </div>
      <div classList={{ "shrink-0": !props.stacked, "w-full": props.stacked }}>{props.children}</div>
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
