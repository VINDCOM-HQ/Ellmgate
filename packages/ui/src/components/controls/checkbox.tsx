import { Checkbox as CheckboxBase } from "@kobalte/core/checkbox"
import { type ComponentProps, type JSX, type ParentProps, Show, splitProps } from "solid-js"
import { Icon } from "../display/icon"

export interface CheckboxProps extends ParentProps<ComponentProps<typeof CheckboxBase>> {
  hideLabel?: boolean
  description?: string
  icon?: JSX.Element
}

export function Checkbox(props: CheckboxProps) {
  const [own, passthrough] = splitProps(props, ["children", "class", "hideLabel", "description", "icon"])
  return (
    <CheckboxBase {...passthrough} data-component="tickbox">
      <CheckboxBase.Input data-slot="tickbox-input" />
      <CheckboxBase.Control data-slot="tickbox-box">
        <CheckboxBase.Indicator data-slot="tickbox-mark">
          {own.icon ?? <Icon name="check" size="sm" />}
        </CheckboxBase.Indicator>
      </CheckboxBase.Control>
      <span data-slot="tickbox-text">
        <Show when={own.children}>
          <CheckboxBase.Label data-slot="tickbox-label" classList={{ "sr-only": own.hideLabel === true }}>
            {own.children}
          </CheckboxBase.Label>
        </Show>
        <Show when={own.description}>
          <CheckboxBase.Description data-slot="tickbox-hint">{own.description}</CheckboxBase.Description>
        </Show>
        <CheckboxBase.ErrorMessage data-slot="tickbox-error" />
      </span>
    </CheckboxBase>
  )
}
