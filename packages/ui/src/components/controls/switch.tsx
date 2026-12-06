import { Switch as SwitchBase } from "@kobalte/core/switch"
import { type ComponentProps, type ParentProps, Show, splitProps } from "solid-js"

export interface SwitchProps extends ParentProps<ComponentProps<typeof SwitchBase>> {
  hideLabel?: boolean
  description?: string
}

export function Switch(props: SwitchProps) {
  const [own, passthrough] = splitProps(props, ["children", "class", "hideLabel", "description"])
  return (
    <SwitchBase {...passthrough} data-component="flip">
      <SwitchBase.Input data-slot="flip-input" />
      <span data-slot="flip-text">
        <Show when={own.children}>
          <SwitchBase.Label data-slot="flip-label" classList={{ "sr-only": own.hideLabel === true }}>
            {own.children}
          </SwitchBase.Label>
        </Show>
        <Show when={own.description}>
          <SwitchBase.Description data-slot="flip-hint">{own.description}</SwitchBase.Description>
        </Show>
        <SwitchBase.ErrorMessage data-slot="flip-error" />
      </span>
      <SwitchBase.Control data-slot="flip-control">
        <SwitchBase.Thumb data-slot="flip-thumb" />
      </SwitchBase.Control>
    </SwitchBase>
  )
}
