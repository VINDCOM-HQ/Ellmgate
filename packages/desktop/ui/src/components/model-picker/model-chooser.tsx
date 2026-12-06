import { createEffect, onCleanup, type Component, type ComponentProps, type JSX, type ValidComponent } from "solid-js"
import { createStore } from "solid-js/store"
import { Popover as Kobalte } from "@kobalte/core/popover"
import { useModalStack } from "@ellmgate-ai/ui/providers/modal-stack"
import { Dialog } from "@ellmgate-ai/ui/overlays/dialog"
import { useLocale } from "@/context/locale/locale"
import { ModelList } from "@/components/model-picker/model-list"
import { watchDismissal, type DismissReason } from "@/components/model-picker/dismiss"

type ModelSelectorTriggerProps = Omit<ComponentProps<typeof Kobalte.Trigger>, "as" | "ref">

type PopoverState = {
  open: boolean
  closedBy: DismissReason | null
  anchor?: HTMLElement
  panel?: HTMLElement
}

export function ModelChooserPopover(props: {
  provider?: string
  children?: JSX.Element
  triggerAs?: ValidComponent
  triggerProps?: ModelSelectorTriggerProps
}) {
  const i18n = useLocale()
  const [view, setView] = createStore<PopoverState>({ open: false, closedBy: null })

  const close = (reason: DismissReason) => setView({ closedBy: reason, open: false })

  const closeOnEscape = (event: KeyboardEvent) => {
    close("escape")
    event.preventDefault()
    event.stopPropagation()
  }

  createEffect(() => {
    if (!view.open) return
    const release = watchDismissal({
      regions: () => [view.panel, view.anchor],
      hasContent: () => view.panel !== undefined,
      dismiss: close,
    })
    onCleanup(release)
  })

  return (
    <Kobalte
      open={view.open}
      modal={false}
      placement="top-start"
      gutter={8}
      onOpenChange={(open) => setView(open ? { open, closedBy: null } : { open })}
    >
      <Kobalte.Trigger
        ref={(element) => setView("anchor", element)}
        as={props.triggerAs ?? "div"}
        {...props.triggerProps}
      >
        {props.children}
      </Kobalte.Trigger>
      <Kobalte.Portal>
        <Kobalte.Content
          ref={(element) => setView("panel", element)}
          class="z-50 flex flex-col w-72 h-80 p-2 overflow-hidden rounded-md border border-border-strong bg-card shadow-raise outline-none"
          onEscapeKeyDown={closeOnEscape}
          onPointerDownOutside={() => close("outside")}
          onFocusOutside={() => close("outside")}
          onCloseAutoFocus={(event) => {
            if (view.closedBy === "outside") event.preventDefault()
            setView("closedBy", null)
          }}
        >
          <Kobalte.Title class="sr-only">{i18n.t("models.picker.heading")}</Kobalte.Title>
          <ModelList class="p-1" provider={props.provider} onSelect={() => setView("open", false)} />
        </Kobalte.Content>
      </Kobalte.Portal>
    </Kobalte>
  )
}

export const ModelChooserDialog: Component<{ provider?: string }> = (props) => {
  const dialog = useModalStack()
  const i18n = useLocale()

  return (
    <Dialog title={i18n.t("models.picker.heading")}>
      <ModelList provider={props.provider} onSelect={() => dialog.dismiss()} />
    </Dialog>
  )
}
