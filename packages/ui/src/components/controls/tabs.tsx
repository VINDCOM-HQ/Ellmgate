import { Tabs as Kobalte } from "@kobalte/core/tabs"
import { type ComponentProps, type JSX, type ParentProps, Show, splitProps } from "solid-js"
import { mergeClassList } from "../../primitives/class-list"

type TabsLook = "normal" | "alt" | "pill" | "settings"
type TabsOrientation = "horizontal" | "vertical"

export type TabsProps = ComponentProps<typeof Kobalte> & {
  look?: TabsLook
  orientation?: TabsOrientation
}

export type TabsTriggerProps = ComponentProps<typeof Kobalte.Trigger> & {
  classes?: { button?: string }
  closeButton?: JSX.Element
  hideCloseButton?: boolean
  onMiddleClick?(): void
}

const AUXILIARY_BUTTON = 1
const CLASS_KEYS = ["class", "classList"] as const

function Tabset(props: TabsProps) {
  const [own, rest] = splitProps(props, [...CLASS_KEYS, "look", "orientation"])
  return (
    <Kobalte
      {...rest}
      orientation={own.orientation}
      data-component="tabset"
      data-variant={own.look ?? "normal"}
      data-orientation={own.orientation ?? "horizontal"}
      classList={mergeClassList(own)}
    />
  )
}

function TabStrip(props: ComponentProps<typeof Kobalte.List>) {
  const [own, rest] = splitProps(props, CLASS_KEYS)
  return <Kobalte.List {...rest} data-slot="tabset-list" classList={mergeClassList(own)} />
}

function Tab(props: ParentProps<TabsTriggerProps>) {
  const [own, rest] = splitProps(props, [
    ...CLASS_KEYS,
    "classes",
    "children",
    "closeButton",
    "hideCloseButton",
    "onMiddleClick",
  ])
  const auxClick = (event: MouseEvent) => {
    const handler = own.onMiddleClick
    if (event.button === AUXILIARY_BUTTON && handler) {
      event.preventDefault()
      handler()
    }
  }
  return (
    <div data-slot="tabset-tab-frame" classList={mergeClassList(own)} onAuxClick={auxClick}>
      <Kobalte.Trigger {...rest} data-slot="tabset-tab" class={own.classes?.button}>
        {own.children}
      </Kobalte.Trigger>
      <Show when={own.closeButton}>
        {(close) => (
          <span data-slot="tabset-tab-close" data-hidden={own.hideCloseButton}>
            {close()}
          </span>
        )}
      </Show>
    </div>
  )
}

function TabPanel(props: ComponentProps<typeof Kobalte.Content>) {
  const [own, rest] = splitProps(props, CLASS_KEYS)
  return <Kobalte.Content {...rest} data-slot="tabset-panel" classList={mergeClassList(own)} />
}

const TabHeading = (props: ParentProps) => <div data-slot="tabset-heading">{props.children}</div>

export const Tabs = Object.assign(Tabset, {
  List: TabStrip,
  Trigger: Tab,
  Content: TabPanel,
  SectionTitle: TabHeading,
})
