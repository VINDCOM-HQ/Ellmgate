import { Button as Kobalte } from "@kobalte/core/button"
import { type ComponentProps, splitProps } from "solid-js"
import { mergeClassList } from "../../primitives/class-list"
import type { Scale } from "../../primitives/scale"
import { Icon, type IconName } from "../display/icon"
import { type ButtonLook, DEFAULT_LOOK } from "./button"

export type GlyphButtonProps = Omit<ComponentProps<"button">, "children"> & {
  glyph: IconName
  size?: Scale
  glyphSize?: Scale
  look?: ButtonLook
}

const glyphScaleFor = (size: Scale | undefined): Scale => (size === "lg" ? "md" : "sm")

export function GlyphButton(props: GlyphButtonProps) {
  const [own, buttonAttrs] = splitProps(props, ["glyph", "look", "size", "glyphSize", "class", "classList"])
  return (
    <Kobalte
      {...buttonAttrs}
      data-component="icon-btn"
      data-look={own.look ?? DEFAULT_LOOK}
      data-size={own.size ?? "md"}
      classList={mergeClassList(own)}
    >
      <Icon name={own.glyph} size={own.glyphSize ?? glyphScaleFor(own.size)} />
    </Kobalte>
  )
}
