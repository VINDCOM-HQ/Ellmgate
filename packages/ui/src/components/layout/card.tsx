import { type ComponentProps, splitProps } from "solid-js"
import { mergeClassList } from "../../primitives/class-list"

export type CardTone = "neutral" | "error" | "warning" | "success" | "info"

export type CardProps = ComponentProps<"div"> & {
  tone?: CardTone
}

export function Card(props: CardProps) {
  const [own, divAttrs] = splitProps(props, ["tone", "class", "classList"])
  return <div {...divAttrs} data-component="tile" data-tone={own.tone ?? "neutral"} classList={mergeClassList(own)} />
}
