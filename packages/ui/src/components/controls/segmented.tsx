import { SegmentedControl } from "@kobalte/core/segmented-control"
import { type ComponentProps, For, type JSX, splitProps } from "solid-js"
import { type ClassInput, mergeClassList } from "../../primitives/class-list"

type SegmentedOwned = "value" | "defaultValue" | "onChange" | "children"
type SegmentSize = "sm" | "md"

type SegmentChoices<T> = {
  options: T[]
  selected?: T
  initial?: T
  keyOf?(item: T): string
  textOf?(item: T): string | JSX.Element
  onChoose?(choice: T | undefined): void
  size?: SegmentSize
}

export type SegmentedProps<T> = Omit<ComponentProps<typeof SegmentedControl>, SegmentedOwned> &
  SegmentChoices<T> &
  ClassInput

const OWN_KEYS = [
  "class",
  "classList",
  "options",
  "selected",
  "initial",
  "keyOf",
  "textOf",
  "onChoose",
  "size",
] as const

export function Segmented<T>(props: SegmentedProps<T>) {
  const [own, rest] = splitProps(props, OWN_KEYS)
  const keyOf = (item: T) => own.keyOf?.(item) ?? String(item)
  const labelOf = (item: T) => own.textOf?.(item) ?? String(item)
  const keyFor = (item: T | undefined) => (item === undefined ? undefined : keyOf(item))
  const lookup = (key: string) => own.options.find((item) => keyOf(item) === key)

  return (
    <SegmentedControl
      {...rest}
      data-component="radio-set"
      data-size={own.size ?? "md"}
      classList={mergeClassList(own)}
      value={keyFor(own.selected)}
      defaultValue={keyFor(own.initial)}
      onChange={(key) => own.onChoose?.(lookup(key))}
    >
      <div role="presentation" data-slot="radio-set-track">
        <SegmentedControl.Indicator data-slot="radio-set-thumb" />
        <For each={own.options}>
          {(item) => (
            <SegmentedControl.Item data-slot="radio-set-item" value={keyOf(item)}>
              <SegmentedControl.ItemInput data-slot="radio-set-input" />
              <SegmentedControl.ItemLabel data-slot="radio-set-label">{labelOf(item)}</SegmentedControl.ItemLabel>
            </SegmentedControl.Item>
          )}
        </For>
      </div>
    </SegmentedControl>
  )
}
