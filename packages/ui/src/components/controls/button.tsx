import { Button as Kobalte } from "@kobalte/core/button"
import { type ComponentProps, Show, splitProps } from "solid-js"
import { mergeClassList } from "../../primitives/class-list"
import type { Scale } from "../../primitives/scale"
import { Icon, type IconName } from "../display/icon"

export type ButtonLook = "filled" | "outlined" | "quiet"

export type ButtonProps = ComponentProps<"button"> & {
  look?: ButtonLook
  size?: Scale
  leadingIcon?: IconName
}

export const DEFAULT_LOOK: ButtonLook = "outlined"

export function Button(props: ButtonProps) {
  const [own, buttonAttrs] = splitProps(props, ["look", "size", "leadingIcon", "class", "classList", "children"])
  return (
    <Kobalte
      {...buttonAttrs}
      data-component="btn"
      data-look={own.look ?? DEFAULT_LOOK}
      data-size={own.size ?? "md"}
      data-leading={own.leadingIcon ? "" : undefined}
      classList={mergeClassList(own)}
    >
      <Show when={own.leadingIcon}>{(name) => <Icon name={name()} size="sm" />}</Show>
      {own.children}
    </Kobalte>
  )
}
