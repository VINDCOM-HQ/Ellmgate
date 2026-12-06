import { TextField as FieldBase } from "@kobalte/core/text-field"
import { type Accessor, type ComponentProps, createSignal, onCleanup, Show, splitProps } from "solid-js"
import { useKitStrings } from "../../providers/kit-strings"
import { GlyphButton } from "./glyph-button"
import { Tooltip } from "../overlays/tooltip"

export interface TextFieldProps
  extends ComponentProps<typeof FieldBase.Input>,
    Partial<
      Pick<
        ComponentProps<typeof FieldBase>,
        | "name"
        | "defaultValue"
        | "value"
        | "onChange"
        | "onKeyDown"
        | "validationState"
        | "required"
        | "disabled"
        | "readOnly"
      >
    > {
  label?: string
  hideLabel?: boolean
  description?: string
  error?: string
  quiet?: boolean
  copyable?: boolean
  multiline?: boolean
}

const COPIED_FEEDBACK_MS = 2000

function createCopier(text: Accessor<string>) {
  const [copied, setCopied] = createSignal(false)
  let reset: ReturnType<typeof setTimeout> | undefined
  onCleanup(() => clearTimeout(reset))
  const copy = async () => {
    await navigator.clipboard.writeText(text())
    setCopied(true)
    clearTimeout(reset)
    reset = setTimeout(() => setCopied(false), COPIED_FEEDBACK_MS)
  }
  return { copied, copy }
}

export function TextField(props: TextFieldProps) {
  const i18n = useKitStrings()
  const [field, own, control] = splitProps(
    props,
    ["name", "defaultValue", "value", "onChange", "onKeyDown", "validationState", "required", "disabled", "readOnly"],
    ["class", "label", "hideLabel", "description", "error", "quiet", "copyable", "multiline"],
  )
  const copier = createCopier(() => field.value ?? field.defaultValue ?? "")
  const copyCaption = () => i18n.t(copier.copied() ? "kit.field.copied" : "kit.field.copy")
  const copyOnClick = () => {
    if (own.copyable) void copier.copy()
  }

  return (
    <FieldBase {...field} data-component="text-field" data-quiet={own.quiet ? "" : undefined} onClick={copyOnClick}>
      <Show when={own.label}>
        <FieldBase.Label data-slot="text-field-label" classList={{ "sr-only": own.hideLabel === true }}>
          {own.label}
        </FieldBase.Label>
      </Show>
      <div data-slot="text-field-frame">
        <Show
          when={own.multiline}
          fallback={<FieldBase.Input {...control} data-slot="text-field-control" class={own.class} />}
        >
          <FieldBase.TextArea {...control} autoResize data-slot="text-field-control" class={own.class} />
        </Show>
        <Show when={own.copyable}>
          <Tooltip content={copyCaption()} placement="top" gutter={4} pinned={copier.copied()} skipDelayDuration={0}>
            <GlyphButton
              type="button"
              data-slot="text-field-copy"
              look="quiet"
              glyph={copier.copied() ? "check" : "link"}
              tabIndex={-1}
              aria-label={copyCaption()}
            />
          </Tooltip>
        </Show>
      </div>
      <Show when={own.description}>
        <FieldBase.Description data-slot="text-field-hint">{own.description}</FieldBase.Description>
      </Show>
      <FieldBase.ErrorMessage data-slot="text-field-error">{own.error}</FieldBase.ErrorMessage>
    </FieldBase>
  )
}
