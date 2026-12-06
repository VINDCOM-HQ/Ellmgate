import { Popover as PopoverBase } from "@kobalte/core/popover"
import {
  type ComponentProps,
  createEffect,
  createSignal,
  type JSX,
  type JSXElement,
  type ParentProps,
  Show,
  splitProps,
  type ValidComponent,
} from "solid-js"
import { useKitStrings } from "../../providers/kit-strings"
import { type ClassInput, mergeClassList } from "../../primitives/class-list"
import { type DismissReason, listenForDismiss } from "../../primitives/dismiss"
import { GlyphButton } from "../controls/glyph-button"

type PanelStyle = JSX.HTMLAttributes<HTMLDivElement>["style"]

type PopoverAnchor<T extends ValidComponent> = {
  anchor?: JSXElement
  anchorAs?: T
  anchorProps?: ComponentProps<T>
}

type PopoverPanel = ClassInput & {
  title?: JSXElement
  description?: JSXElement
  style?: PanelStyle
  portal?: boolean
}

export type PopoverProps<T extends ValidComponent = "div"> = ParentProps &
  Omit<ComponentProps<typeof PopoverBase>, "children"> &
  PopoverAnchor<T> &
  PopoverPanel

function createOpenState(props: {
  readonly open?: boolean
  readonly defaultOpen?: boolean
  readonly onOpenChange?: (open: boolean) => void
}) {
  const [internal, setInternal] = createSignal(props.defaultOpen ?? false)
  const isControlled = () => props.open !== undefined
  const isOpen = () => (isControlled() ? props.open === true : internal())
  const setOpen = (next: boolean) => {
    props.onOpenChange?.(next)
    if (!isControlled()) setInternal(next)
  }
  return { isOpen, setOpen }
}

export function Popover<T extends ValidComponent = "div">(props: PopoverProps<T>): JSX.Element
export function Popover(
  props: Omit<PopoverProps<ValidComponent>, "anchorProps"> & { anchorProps?: Record<string, unknown> },
) {
  const i18n = useKitStrings()
  const [own, state, passthrough] = splitProps(
    props,
    [
      "anchor",
      "anchorAs",
      "anchorProps",
      "title",
      "description",
      "class",
      "classList",
      "style",
      "children",
      "portal",
      "modal",
    ],
    ["open", "defaultOpen", "onOpenChange"],
  )
  const openState = createOpenState(state)
  const [panel, setPanel] = createSignal<HTMLElement>()
  const [anchorEl, setAnchorEl] = createSignal<HTMLElement>()
  const [lastDismiss, setLastDismiss] = createSignal<DismissReason>()

  const changeOpen = (next: boolean) => {
    if (next) setLastDismiss(undefined)
    openState.setOpen(next)
  }

  createEffect(() => {
    if (!openState.isOpen()) return
    listenForDismiss({
      within: () => [panel(), anchorEl()],
      onDismiss: (reason) => {
        setLastDismiss(reason)
        changeOpen(false)
      },
    })
  })

  const restoreFocus = (event: Event) => {
    if (lastDismiss() === "outside") event.preventDefault()
    setLastDismiss(undefined)
  }

  const surface = () => (
    <PopoverBase.Content
      ref={setPanel}
      data-component="pop-panel"
      classList={mergeClassList(own)}
      style={own.style}
      onCloseAutoFocus={restoreFocus}
    >
      <Show when={own.title}>
        <header data-slot="pop-head">
          <PopoverBase.Title data-slot="pop-title">{own.title}</PopoverBase.Title>
          <PopoverBase.CloseButton
            data-slot="pop-close"
            as={GlyphButton}
            glyph="close"
            look="quiet"
            aria-label={i18n.t("kit.button.close")}
          />
        </header>
      </Show>
      <Show when={own.description}>
        <PopoverBase.Description data-slot="pop-desc">{own.description}</PopoverBase.Description>
      </Show>
      <div data-slot="pop-body">{own.children}</div>
    </PopoverBase.Content>
  )

  return (
    <PopoverBase
      gutter={4}
      {...passthrough}
      open={openState.isOpen()}
      onOpenChange={changeOpen}
      modal={own.modal ?? false}
    >
      <PopoverBase.Trigger<ValidComponent>
        ref={setAnchorEl}
        as={own.anchorAs ?? "div"}
        data-slot="pop-anchor"
        {...own.anchorProps}
      >
        {own.anchor}
      </PopoverBase.Trigger>
      <Show when={own.portal ?? true} fallback={surface()}>
        <PopoverBase.Portal>{surface()}</PopoverBase.Portal>
      </Show>
    </PopoverBase>
  )
}
