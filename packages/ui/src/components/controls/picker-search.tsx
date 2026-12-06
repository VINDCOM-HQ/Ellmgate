import { type JSX, Show } from "solid-js"
import { useKitStrings } from "../../providers/kit-strings"
import { Icon } from "../display/icon"
import { GlyphButton } from "./glyph-button"
import { TextField } from "./text-field"

export type PickerSearchOptions = {
  placeholder?: string
  class?: string
  action?: JSX.Element
  autofocus?: boolean
  noGlyph?: boolean
}

type PickerSearchProps = {
  readonly options: PickerSearchOptions
  readonly value: string
  readonly onChange: (value: string) => void
  readonly onClear: () => void
  readonly onKeyDown: (event: KeyboardEvent) => void
  readonly inputRef: (element: HTMLInputElement | HTMLTextAreaElement) => void
}

function focusFieldInside(event: PointerEvent) {
  event.stopPropagation()
  const host = event.currentTarget
  if (!(host instanceof HTMLElement)) return
  const field = host.querySelector("input, textarea")
  if (field instanceof HTMLElement) field.focus()
}

export function PickerSearch(props: PickerSearchProps) {
  const i18n = useKitStrings()
  return (
    <div data-slot="picker-search-frame">
      <div
        data-slot="picker-search"
        classList={{ [props.options.class ?? ""]: Boolean(props.options.class) }}
        onPointerDown={focusFieldInside}
      >
        <div data-slot="picker-search-bar">
          <Show when={!props.options.noGlyph}>
            <Icon name="magnifying-glass" />
          </Show>
          <TextField
            ref={props.inputRef}
            data-slot="picker-search-field"
            type="text"
            quiet
            autofocus={props.options.autofocus}
            placeholder={props.options.placeholder}
            value={props.value}
            onChange={props.onChange}
            onKeyDown={props.onKeyDown}
            spellcheck={false}
            autocorrect="off"
            autocomplete="off"
            autocapitalize="off"
          />
        </div>
        <Show when={props.value}>
          <GlyphButton glyph="circle-x" look="quiet" aria-label={i18n.t("kit.picker.clear")} onClick={props.onClear} />
        </Show>
      </div>
      {props.options.action}
    </div>
  )
}
