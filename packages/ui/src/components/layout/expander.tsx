import { Collapsible as Kobalte, type CollapsibleRootProps } from "@kobalte/core/collapsible"
import { type ComponentProps, type ParentProps, splitProps } from "solid-js"
import { type ClassInput, mergeClassList } from "../../primitives/class-list"
import { slotted } from "../../primitives/slotted"
import { Icon } from "../display/icon"

export type ExpanderProps = ParentProps<CollapsibleRootProps> & ClassInput & { quiet?: boolean }

function ExpanderRoot(props: ExpanderProps) {
  const [look, rest] = splitProps(props, ["class", "classList", "quiet"])
  return (
    <Kobalte
      {...rest}
      data-component="expander"
      data-quiet={look.quiet ? "" : undefined}
      classList={mergeClassList(look)}
    />
  )
}

function Chevron(props: ComponentProps<"span">) {
  return (
    <span {...props} data-slot="expander-chevron">
      <Icon size="sm" name="chevron-grabber-vertical" />
    </span>
  )
}

export const Expander = Object.assign(ExpanderRoot, {
  Chevron,
  Trigger: slotted(Kobalte.Trigger, { slot: "expander-toggle" }),
  Content: slotted(Kobalte.Content, { slot: "expander-body" }),
})
