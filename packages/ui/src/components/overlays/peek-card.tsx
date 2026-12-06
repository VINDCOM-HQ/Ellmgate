import { HoverCard as Kobalte } from "@kobalte/core/hover-card"
import { type ComponentProps, type JSX, splitProps } from "solid-js"
import { mergeClassList } from "../../primitives/class-list"

type PeekRoot = Omit<ComponentProps<typeof Kobalte>, "children">

export type PeekCardProps = PeekRoot &
  Pick<ComponentProps<"div">, "class" | "classList"> & {
    anchor: JSX.Element
    portalTo?: HTMLElement
    children?: JSX.Element
  }

export function PeekCard(props: PeekCardProps) {
  const [own, root] = splitProps(props, ["anchor", "portalTo", "class", "classList", "children"])
  return (
    <Kobalte gutter={4} {...root}>
      <Kobalte.Trigger as="div" data-slot="peek-anchor">
        {own.anchor}
      </Kobalte.Trigger>
      <Kobalte.Portal mount={own.portalTo}>
        <Kobalte.Content data-component="peek-panel" classList={mergeClassList(own)}>
          <div data-slot="peek-body">{own.children}</div>
        </Kobalte.Content>
      </Kobalte.Portal>
    </Kobalte>
  )
}
