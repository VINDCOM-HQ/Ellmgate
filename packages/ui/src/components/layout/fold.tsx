import { Accordion as AccordionBase } from "@kobalte/core/accordion"
import { slotted } from "../../primitives/slotted"

export const Fold = Object.assign(slotted(AccordionBase, { component: "fold" }), {
  Item: slotted(AccordionBase.Item, { slot: "fold-item" }),
  Header: slotted(AccordionBase.Header, { slot: "fold-head" }),
  Trigger: slotted(AccordionBase.Trigger, { slot: "fold-toggle" }),
  Content: slotted(AccordionBase.Content, { slot: "fold-body" }),
})
