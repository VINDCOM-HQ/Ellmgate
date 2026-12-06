import { Dialog as Kobalte } from "@kobalte/core/dialog"
import { keepOpenForWindowChrome } from "../../primitives/window-chrome"
import { type JSX, type ParentProps, Show } from "solid-js"
import { useKitStrings } from "../../providers/kit-strings"
import { type ClassInput, mergeClassList } from "../../primitives/class-list"
import { GlyphButton } from "../controls/glyph-button"

type DialogSize = "md" | "lg" | "xl"

type DialogSlots = {
  title?: JSX.Element
  description?: JSX.Element
  action?: JSX.Element
}

type DialogLayout = {
  size?: DialogSize
  fit?: boolean
  transition?: boolean
}

export type DialogProps = ParentProps<DialogSlots & DialogLayout & ClassInput>

const flag = (on: boolean | undefined) => (on ? true : undefined)

function focusPreferredChild(event: Event) {
  const host = event.currentTarget
  const preferred = host instanceof HTMLElement ? host.querySelector("[autofocus]") : null
  if (preferred instanceof HTMLElement) {
    event.preventDefault()
    preferred.focus()
  }
}

function CloseControl() {
  const { t } = useKitStrings()
  return (
    <Kobalte.CloseButton
      data-slot="modal-close"
      as={GlyphButton}
      glyph="close"
      look="quiet"
      aria-label={t("kit.button.close")}
    />
  )
}

function DialogHeader(props: DialogSlots) {
  return (
    <header data-slot="modal-head">
      <Show when={props.title}>{(title) => <Kobalte.Title data-slot="modal-title">{title()}</Kobalte.Title>}</Show>
      <Show when={props.action} fallback={<CloseControl />}>
        {props.action}
      </Show>
    </header>
  )
}

export function Dialog(props: DialogProps) {
  const headed = () => props.title !== undefined || props.action !== undefined
  return (
    <div
      data-component="modal-shell"
      data-size={props.size ?? "md"}
      data-fit={flag(props.fit)}
      data-transition={flag(props.transition)}
    >
      <div data-slot="modal-frame">
        <Kobalte.Content
          data-slot="modal-panel"
          data-no-header={headed() ? undefined : ""}
          classList={mergeClassList(props)}
          onOpenAutoFocus={focusPreferredChild}
          onInteractOutside={keepOpenForWindowChrome}
        >
          <Show when={headed()}>
            <DialogHeader title={props.title} action={props.action} />
          </Show>
          <Show when={props.description}>
            {(description) => <Kobalte.Description data-slot="modal-desc">{description()}</Kobalte.Description>}
          </Show>
          <div data-slot="modal-body">{props.children}</div>
        </Kobalte.Content>
      </div>
    </div>
  )
}
