import { type ComponentProps, splitProps } from "solid-js"
import type { Scale } from "../../primitives/scale"
import { mergeClassList } from "../../primitives/class-list"
import { type IconName, iconSet } from "./icon-set"

export type { IconName }

export type IconProps = Omit<ComponentProps<"svg">, "name"> & {
  name: IconName
  size?: Scale
}

export function Icon(props: IconProps) {
  const [own, svgAttrs] = splitProps(props, ["name", "size", "class", "classList"])
  return (
    <span data-component="glyph" data-size={own.size ?? "md"}>
      <svg
        data-slot="glyph-svg"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="1.75"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
        classList={mergeClassList(own)}
        innerHTML={iconSet[own.name]}
        {...svgAttrs}
      />
    </span>
  )
}
