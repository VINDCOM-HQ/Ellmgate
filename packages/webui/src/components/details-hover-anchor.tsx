import { Show, type JSX } from "solid-js"

export function webuiPrefersHover(): boolean {
  if (typeof window === "undefined") return true
  return window.matchMedia("(hover: hover) and (pointer: fine)").matches
}

function prefersHover(): boolean {
  return webuiPrefersHover()
}

export function detailsLeaveButton(
  e: MouseEvent,
  panelEl: HTMLElement | undefined,
  setOpen: (v: boolean) => void,
): void {
  const to = e.relatedTarget as Node | null
  if (to && panelEl?.contains(to)) return
  if (prefersHover()) setOpen(false)
}

export function detailsLeavePanel(
  e: MouseEvent,
  buttonEl: HTMLElement | undefined,
  setOpen: (v: boolean) => void,
): void {
  const to = e.relatedTarget as Node | null
  if (to && buttonEl?.contains(to)) return
  if (prefersHover()) setOpen(false)
}

const DETAILS_PANEL_SHELL =
  "z-[60] flex max-h-[min(22rem,70vh)] flex-col overflow-hidden rounded-[var(--webui-user-bubble-radius)] bg-[var(--webui-user-msg-bg)] type-body text-foreground shadow-sm"

export function DetailsHoverAnchor(props: {
  open: () => boolean
  setOpen: (v: boolean) => void
  align: "center" | "end"
  trigger: JSX.Element
  panel: JSX.Element
}) {
  return (
    <div
      class="relative flex flex-col-reverse gap-1"
      classList={{
        "items-center": props.align === "center",
        "items-end": props.align === "end",
      }}
      onMouseEnter={() => {
        if (prefersHover()) props.setOpen(true)
      }}
      onMouseLeave={() => {
        if (prefersHover()) props.setOpen(false)
      }}
    >
      {props.trigger}
      <Show when={props.open()}>
        <div
          class={`${DETAILS_PANEL_SHELL} w-[min(20rem,calc(100vw-1rem))]`}
          role="region"
          aria-label="Connection details"
          onClick={(e) => e.stopPropagation()}
        >
          <div class="max-h-[min(22rem,70vh)] min-h-0 overflow-y-auto overflow-x-hidden px-2 py-2.5">{props.panel}</div>
        </div>
      </Show>
    </div>
  )
}

export function WebuiDetailsDockedPanel(props: {
  children: JSX.Element
  ref?: (el: HTMLDivElement) => void
  onMouseLeave?: (e: MouseEvent) => void
  wide?: boolean
  noPad?: boolean
}) {
  return (
    <div
      ref={props.ref}
      class={`absolute bottom-full mb-1 min-w-0 ${DETAILS_PANEL_SHELL}`}
      classList={{
        "left-0 right-0": !props.wide,
        "left-2 w-60": !!props.wide,
      }}
      role="region"
      aria-label="Connection details"
      onClick={(e) => e.stopPropagation()}
      onMouseLeave={props.onMouseLeave}
    >
      <div
        class="max-h-[min(22rem,70vh)] min-h-0 overflow-y-auto overflow-x-hidden"
        classList={{ "px-2 py-2.5": !props.noPad }}
      >
        {props.children}
      </div>
    </div>
  )
}

export function toggleDetailsIfNoHover(open: () => boolean, setOpen: (v: boolean) => void): void {
  if (prefersHover()) return
  setOpen(!open())
}
