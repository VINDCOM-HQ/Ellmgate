import { type ComponentProps, splitProps } from "solid-js"
import { mergeClassList } from "../../primitives/class-list"

export type ChipTone = "success" | "warning" | "danger" | "info" | "brand"

export type ChipProps = ComponentProps<"span"> & {
  size?: "md" | "lg"
  tone?: ChipTone
}

export function Chip(props: ChipProps) {
  const [own, spanAttrs] = splitProps(props, ["size", "tone", "class", "classList"])
  return (
    <span
      {...spanAttrs}
      data-component="chip"
      data-size={own.size ?? "md"}
      data-tone={own.tone}
      classList={mergeClassList(own)}
    />
  )
}
