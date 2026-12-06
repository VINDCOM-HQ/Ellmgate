import { type ComponentProps, splitProps } from "solid-js"
import { mergeClassList } from "../../primitives/class-list"

export type ChipProps = ComponentProps<"span"> & {
  size?: "md" | "lg"
}

export function Chip(props: ChipProps) {
  const [own, spanAttrs] = splitProps(props, ["size", "class", "classList"])
  return <span {...spanAttrs} data-component="chip" data-size={own.size ?? "md"} classList={mergeClassList(own)} />
}
