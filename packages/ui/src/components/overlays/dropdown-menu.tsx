import { DropdownMenu as MenuBase } from "@kobalte/core/dropdown-menu"
import { slotted } from "../../primitives/slotted"

export const DropdownMenu = Object.assign(slotted(MenuBase, { component: "drop-menu" }), {
  Trigger: slotted(MenuBase.Trigger, { slot: "drop-menu-anchor" }),
  Icon: slotted(MenuBase.Icon, { slot: "menu-icon" }),
  Portal: MenuBase.Portal,
  Content: slotted(MenuBase.Content, { component: "drop-menu-panel" }),
  Arrow: slotted(MenuBase.Arrow, { slot: "menu-arrow" }),
  Separator: slotted(MenuBase.Separator, { slot: "menu-separator" }),
  Group: slotted(MenuBase.Group, { slot: "menu-group" }),
  GroupLabel: slotted(MenuBase.GroupLabel, { slot: "menu-group-label" }),
  Item: slotted(MenuBase.Item, { slot: "menu-item" }),
  ItemLabel: slotted(MenuBase.ItemLabel, { slot: "menu-item-label" }),
  ItemDescription: slotted(MenuBase.ItemDescription, { slot: "menu-item-description" }),
  ItemIndicator: slotted(MenuBase.ItemIndicator, { slot: "menu-item-indicator" }),
  RadioGroup: slotted(MenuBase.RadioGroup, { slot: "menu-radio-group" }),
  RadioItem: slotted(MenuBase.RadioItem, { slot: "menu-item" }),
  CheckboxItem: slotted(MenuBase.CheckboxItem, { slot: "menu-item" }),
  Sub: MenuBase.Sub,
  SubTrigger: slotted(MenuBase.SubTrigger, { slot: "menu-sub-trigger" }),
  SubContent: slotted(MenuBase.SubContent, { component: "drop-menu-subpanel" }),
})
