import { type Component, type JSX, splitProps } from "solid-js"
import { mergeClassList } from "../../primitives/class-list"
import sprite from "./provider-icons/sprite.svg"
import type { IconName } from "./provider-icons/types"

export type ProviderIconProps = JSX.SVGElementTags["svg"] & {
  id: IconName
}

export const ProviderIcon: Component<ProviderIconProps> = (props) => {
  const [own, passthrough] = splitProps(props, ["id", "class", "classList"])
  return (
    <svg {...passthrough} data-component="provider-glyph" classList={mergeClassList(own)}>
      <use href={`${sprite}#${own.id}`} />
    </svg>
  )
}
