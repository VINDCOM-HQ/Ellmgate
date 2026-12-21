import { Select as Kobalte } from "@kobalte/core/select"
import { type ComponentProps, createMemo, type JSX, onCleanup, Show, splitProps } from "solid-js"
import { toSections } from "../../primitives/list-model"
import { mergeClassList } from "../../primitives/class-list"
import type { Scale } from "../../primitives/scale"
import { Icon } from "../display/icon"
import { Button, type ButtonLook } from "./button"

type Projection<T> = (item: T) => string
type Release = () => void
type DivAttributes = ComponentProps<"div">

type SelectChoices<T> = {
  options: T[]
  selected?: T
  keyOf?: Projection<T>
  textOf?: Projection<T>
  groupOf?: Projection<T>
  placeholder?: string
  onChoose?(item: T | undefined): void
  onPreview?(item: T | undefined): Release | void
  onOpenChange?(open: boolean): void
  optionView?(item: T | undefined): JSX.Element
  anchorLead?(item: T | undefined): JSX.Element
}

type SelectAppearance = {
  look?: ButtonLook
  size?: Scale
  compact?: boolean
  disabled?: boolean
  class?: DivAttributes["class"]
  classList?: DivAttributes["classList"]
  valueClass?: DivAttributes["class"]
  anchorStyle?: JSX.CSSProperties
  "data-action"?: string
  "aria-labelledby"?: string
  "aria-describedby"?: string
}

export type SelectProps<T> = SelectChoices<T> & SelectAppearance

type Section<T> = { readonly category: string; readonly entries: T[] }

function sectionsOf<T>(options: readonly T[], groupOf?: Projection<T>): Section<T>[] {
  return toSections(options, { groupOf }).map((group) => ({
    category: group.heading,
    entries: [...group.entries],
  }))
}

function createPreview<T>(keyOf: Projection<T>, listener: () => SelectChoices<T>["onPreview"]) {
  let shownKey: string | undefined
  let release: Release | void
  const stop = () => {
    release?.()
    release = undefined
    shownKey = undefined
  }
  const show = (item: T) => {
    const notify = listener()
    const key = keyOf(item)
    if (!notify || key === shownKey) return
    release?.()
    release = notify(item)
    shownKey = key
  }
  onCleanup(stop)
  return { show, stop }
}

const CHOICE_KEYS = [
  "options",
  "selected",
  "keyOf",
  "textOf",
  "groupOf",
  "placeholder",
  "onChoose",
  "onPreview",
  "onOpenChange",
  "optionView",
  "anchorLead",
] as const

function OptionRow(props: { entry: ComponentProps<typeof Kobalte.Item>; label: JSX.Element }) {
  return (
    <Kobalte.Item {...props.entry} data-slot="chooser-item">
      <span data-slot="chooser-item-label">{props.label}</span>
      <Kobalte.ItemIndicator data-slot="chooser-item-check">
        <Icon name="check-small" size="sm" />
      </Kobalte.ItemIndicator>
    </Kobalte.Item>
  )
}

export function Select<T>(props: SelectProps<T>) {
  const [choice, look] = splitProps(props, CHOICE_KEYS)
  const keyOf = (item: T) => choice.keyOf?.(item) ?? String(item)
  const textOf = (item: T) => choice.textOf?.(item) ?? String(item)
  const preview = createPreview(keyOf, () => choice.onPreview)
  const sections = createMemo(() => sectionsOf(choice.options, choice.groupOf))
  const classes = () => mergeClassList(look)
  const caption = (item: T | undefined) => (item === undefined ? (choice.placeholder ?? "") : textOf(item))
  const optionLabel = (item: T) => (choice.optionView ? choice.optionView(item) : textOf(item))

  const chosen = (item: T | null) => {
    choice.onChoose?.(item ?? undefined)
    preview.stop()
  }
  const toggled = (open: boolean) => {
    choice.onOpenChange?.(open)
    if (!open) preview.stop()
  }

  return (
    <Kobalte<T, Section<T>>
      data-component="chooser"
      data-action={look["data-action"]}
      data-compact={look.compact ? "" : undefined}
      disabled={look.disabled}
      placement={look.compact ? "bottom-end" : "bottom-start"}
      gutter={4}
      value={choice.selected}
      options={sections()}
      optionValue={keyOf}
      optionTextValue={textOf}
      optionGroupChildren="entries"
      placeholder={choice.placeholder}
      sectionComponent={(section) => (
        <Kobalte.Section data-slot="chooser-section">{section.section.rawValue.category}</Kobalte.Section>
      )}
      itemComponent={(entry) => {
        const item = entry.item.rawValue
        return (
          <OptionRow
            entry={{
              item: entry.item,
              "aria-label": textOf(item),
              classList: classes(),
              onPointerEnter: () => preview.show(item),
              onPointerMove: () => preview.show(item),
              onFocus: () => preview.show(item),
            }}
            label={optionLabel(item)}
          />
        )
      }}
      onChange={chosen}
      onOpenChange={toggled}
    >
      <Kobalte.Trigger
        as={Button}
        data-slot="chooser-anchor"
        aria-labelledby={look["aria-labelledby"]}
        aria-describedby={look["aria-describedby"]}
        disabled={look.disabled}
        size={look.size}
        look={look.look}
        style={look.anchorStyle}
        classList={classes()}
      >
        <Show when={choice.anchorLead}>
          {(lead) => <span data-slot="chooser-anchor-lead">{lead()(choice.selected)}</span>}
        </Show>
        <Kobalte.Value<T> data-slot="chooser-anchor-value" class={look.valueClass}>
          {(state) => caption(state.selectedOption() ?? choice.selected)}
        </Kobalte.Value>
        <Kobalte.Icon data-slot="chooser-anchor-icon">
          <Icon name={look.compact ? "selector" : "chevron-down"} size="sm" />
        </Kobalte.Icon>
      </Kobalte.Trigger>
      <Kobalte.Portal
        ref={(portal) => {
          portal.setAttribute("data-kb-top-layer", "")
          portal.setAttribute("data-react-aria-top-layer", "true")
        }}
      >
        <Kobalte.Content
          data-component="chooser-panel"
          data-compact={look.compact ? "" : undefined}
          classList={classes()}
        >
          <Kobalte.Listbox data-slot="chooser-list" />
        </Kobalte.Content>
      </Kobalte.Portal>
    </Kobalte>
  )
}
