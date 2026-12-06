import { Accordion as Kobalte } from "@kobalte/core/accordion"
import type { ComponentProps, JSX } from "solid-js"

export type FoldStickyHeadProps = Pick<ComponentProps<"div">, "class" | "classList"> & {
  children?: JSX.Element
}

export function FoldStickyHead(props: FoldStickyHeadProps) {
  return (
    <Kobalte.Header
      data-component="fold-sticky-head"
      data-slot="fold-head"
      class={props.class}
      classList={props.classList}
    >
      {props.children}
    </Kobalte.Header>
  )
}
