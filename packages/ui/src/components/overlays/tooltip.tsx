import { Tooltip as Kobalte } from "@kobalte/core/tooltip"
import { type ComponentProps, createSignal, type JSX, Show, splitProps } from "solid-js"

type TooltipRoot = Omit<ComponentProps<typeof Kobalte>, "children">

export type TooltipProps = TooltipRoot & {
  content: JSX.Element
  children?: JSX.Element
  class?: string
  panelClass?: string
  panelStyle?: JSX.CSSProperties
  suppress?: boolean
  pinned?: boolean
}

export type ShortcutTipProps = Omit<TooltipProps, "content"> & {
  label: string
  shortcut: string
}

const OWN_KEYS = ["content", "children", "class", "panelClass", "panelStyle", "suppress", "pinned"] as const

export function Tooltip(props: TooltipProps) {
  const [own, root] = splitProps(props, OWN_KEYS)
  const [hovered, setHovered] = createSignal(false)
  const open = () => own.pinned === true || hovered()

  return (
    <Show when={!own.suppress} fallback={own.children}>
      <Kobalte gutter={4} {...root} open={open()} onOpenChange={setHovered}>
        <Kobalte.Trigger
          as="div"
          data-component="tip-anchor"
          class={own.class}
          onFocusIn={() => setHovered(true)}
          onFocusOut={() => setHovered(false)}
        >
          {own.children}
        </Kobalte.Trigger>
        <Kobalte.Portal>
          <Kobalte.Content
            data-component="tip"
            data-placement={root.placement}
            data-pinned={own.pinned}
            class={own.panelClass}
            style={own.panelStyle}
          >
            {own.content}
          </Kobalte.Content>
        </Kobalte.Portal>
      </Kobalte>
    </Show>
  )
}

function ShortcutCaption(props: { label: string; shortcut: string }) {
  return (
    <span data-slot="tip-shortcut">
      <span>{props.label}</span>
      <kbd data-slot="tip-shortcut-key">{props.shortcut}</kbd>
    </span>
  )
}

export function ShortcutTip(props: ShortcutTipProps) {
  const [caption, tip] = splitProps(props, ["label", "shortcut"])
  return <Tooltip {...tip} content={<ShortcutCaption label={caption.label} shortcut={caption.shortcut} />} />
}
