import { For, Show, createEffect, createSignal, onCleanup, type Accessor, type JSX } from "solid-js"
import { Portal } from "solid-js/web"
import { Tooltip } from "@ellmgate-ai/ui/overlays/tooltip"
import type { PersonaProject } from "@/hooks/use-persona-projects"
import { COMPOSER_STYLE_OPTIONS, type ComposerStyleValue } from "@/utils/composer-prompt-extras"
import {
  COMPOSER_ADD_MENU_HINT_ITEMS,
  COMPOSER_ADD_MENU_HINT_TITLE,
  COMPOSER_ADD_MENU_LABELS,
  type SubmenuKey,
} from "./composer-add-menu-items"
import { SolarAddCircle } from "./solar-linear-icons"

const ICON_PAPERCLIP =
  '<path fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="1.5" d="m7.918 17.807l7.89-7.553a2.253 2.253 0 0 0 0-3.284a2.503 2.503 0 0 0-3.43 0l-7.834 7.498a4.28 4.28 0 0 0 0 6.24c1.8 1.723 4.718 1.723 6.518 0l7.949-7.608c2.652-2.54 2.652-6.656 0-9.196s-6.954-2.539-9.607 0L3 10.034"/>'
const ICON_WIDGET_5 =
  '<path fill="none" stroke="currentColor" stroke-width="1.5" d="M13.5 15.5c0-1.886 0-2.828.586-3.414s1.528-.586 3.414-.586s2.828 0 3.414.586s.586 1.528.586 3.414v2c0 1.886 0 2.828-.586 3.414s-1.528.586-3.414.586s-2.828 0-3.414-.586s-.586-1.528-.586-3.414zM2 8.5c0 1.886 0 2.828.586 3.414S4.114 12.5 6 12.5s2.828 0 3.414-.586S10 10.386 10 8.5v-2c0-1.886 0-2.828-.586-3.414S7.886 2.5 6 2.5s-2.828 0-3.414.586S2 4.614 2 6.5zm11.5-3c0-.932 0-1.398.152-1.765a2 2 0 0 1 1.083-1.083c.367-.152.833-.152 1.765-.152h2c.932 0 1.398 0 1.765.152a2 2 0 0 1 1.083 1.083c.152.367.152.833.152 1.765s0 1.398-.152 1.765a2 2 0 0 1-1.083 1.083c-.367.152-.833.152-1.765.152h-2c-.932 0-1.398 0-1.765-.152a2 2 0 0 1-1.083-1.083C13.5 6.898 13.5 6.432 13.5 5.5ZM2 18.5c0 .932 0 1.398.152 1.765a2 2 0 0 0 1.083 1.083c.367.152.833.152 1.765.152h2c.932 0 1.398 0 1.765-.152a2 2 0 0 0 1.083-1.083C10 19.898 10 19.432 10 18.5s0-1.398-.152-1.765a2 2 0 0 0-1.083-1.083C8.398 15.5 7.932 15.5 7 15.5H5c-.932 0-1.398 0-1.765.152a2 2 0 0 0-1.083 1.083C2 17.102 2 17.568 2 18.5Z"/>'
const ICON_PEN =
  '<g fill="none" stroke="currentColor" stroke-width="1.5"><path stroke-linecap="round" d="M4 22h16"/><path d="m13.888 3.663l.742-.742a3.146 3.146 0 1 1 4.449 4.45l-.742.74m-4.449-4.448s.093 1.576 1.483 2.966s2.966 1.483 2.966 1.483m-4.449-4.45L7.071 10.48c-.462.462-.693.692-.891.947a5.2 5.2 0 0 0-.599.969c-.139.291-.242.601-.449 1.22l-.875 2.626m14.08-8.13l-6.817 6.817c-.462.462-.692.692-.947.891q-.451.352-.969.599c-.291.139-.601.242-1.22.448l-2.626.876m0 0l-.641.213a.848.848 0 0 1-1.073-1.073l.213-.641m1.501 1.5l-1.5-1.5"/></g>'
const ICON_CHEVRON_RIGHT =
  '<path fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.5" d="m9 5l6 7l-6 7"/>'

const ROW =
  "composer-add-menu-row flex min-h-[36px] w-full min-w-0 cursor-default items-center gap-2.5 rounded-lg px-2 py-1.5 type-label-sm text-foreground outline-none"

const ROW_SUBMENU_OPEN = "bg-[color:var(--webui-hover-subtle)]"

const PANEL_CLASS =
  "webui-chat-theme webui-composer-add-menu max-h-[min(70vh,28rem)] min-w-[17.5rem] overflow-y-auto rounded-xl border border-border bg-[var(--webui-composer-bg)] p-1.5 type-label-sm text-foreground shadow-xl"

const SUB_PANEL_CLASS =
  "webui-chat-theme webui-composer-add-menu webui-composer-add-submenu w-[min(100vw-2rem,13.5rem)] max-w-[min(100vw-2rem,20rem)] max-h-[min(70vh,28rem)] overflow-y-auto rounded-xl border border-border bg-[var(--webui-composer-bg)] p-1.5 type-label-sm text-foreground shadow-xl"

const PANEL_MIN_W = 280
const PANEL_EST_H = 420
const SUB_EST_W = 220
const SUB_EST_H = 280
const MENU_EDGE_GAP_PX = 10
const VIEWPORT_PAD_PX = 8
const SUB_PANEL_PAD_PX = 6

const Z_MAIN = 2147483620
const Z_SUB = 2147483630

function ComposerAddMenuTriggerHint(): JSX.Element {
  return (
    <div class="flex flex-col gap-2 text-left">
      <span class="text-[12px] font-semibold leading-snug text-[var(--webui-portal-surface-text)]">
        {COMPOSER_ADD_MENU_HINT_TITLE}
      </span>
      <ul class="m-0 list-none space-y-1 pl-0 text-[11px] font-normal leading-snug text-[rgba(255,255,255,0.82)]">
        <For each={[...COMPOSER_ADD_MENU_HINT_ITEMS]}>{(item) => <li>{item}</li>}</For>
      </ul>
    </div>
  )
}

function computePanelPosition(anchor: DOMRect, panelHeight: number): { top: number; left: number } {
  const gap = MENU_EDGE_GAP_PX
  const pad = VIEWPORT_PAD_PX

  let left = anchor.left
  if (left + PANEL_MIN_W > window.innerWidth - pad) {
    left = Math.max(pad, window.innerWidth - PANEL_MIN_W - pad)
  }

  let top = anchor.top - panelHeight - gap

  if (top < pad) {
    top = anchor.bottom + gap
  }

  if (top + panelHeight > window.innerHeight - pad) {
    top = Math.max(pad, window.innerHeight - panelHeight - pad)
  }

  return { top, left }
}

function computeSubPanelPosition(
  mainRect: DOMRect,
  rowRect: DOMRect,
  subWidth: number,
  subHeight: number,
): { top: number; left: number } {
  const pad = VIEWPORT_PAD_PX
  let left = mainRect.right
  if (left + subWidth > window.innerWidth - pad) {
    left = mainRect.left - subWidth
  }
  left = Math.max(pad, Math.min(left, window.innerWidth - subWidth - pad))

  let top = rowRect.top - SUB_PANEL_PAD_PX
  if (top + subHeight > window.innerHeight - pad) {
    top = window.innerHeight - subHeight - pad
  }
  if (top < pad) top = pad
  return { top, left }
}

function MenuGlyph(props: { body: string; class?: string; size?: number }): JSX.Element {
  return (
    <svg
      class={["shrink-0 text-current opacity-95", props.class].filter(Boolean).join(" ")}
      width={props.size ?? 16}
      height={props.size ?? 16}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      innerHTML={props.body}
    />
  )
}

export type ComposerAddMenuProps = {
  disabled: boolean
  onAddFiles: () => void
  styleChoice: Accessor<ComposerStyleValue>
  setStyleChoice: (v: ComposerStyleValue) => void
  projects: PersonaProject[]
  onCreateProject: (name: string) => void
}

export function ComposerAddMenu(props: ComposerAddMenuProps) {
  const [open, setOpen] = createSignal(false)
  const [pos, setPos] = createSignal({ top: 0, left: 0 })
  const [subPos, setSubPos] = createSignal({ top: 0, left: 0 })
  const [submenu, setSubmenu] = createSignal<SubmenuKey | null>(null)

  let anchorEl: HTMLButtonElement | undefined
  let panelEl: HTMLDivElement | undefined
  let subPanelEl: HTMLDivElement | undefined
  let subAnchorEl: HTMLButtonElement | undefined

  function positionPanel() {
    if (!anchorEl) return
    const anchor = anchorEl.getBoundingClientRect()
    const h = panelEl && panelEl.offsetHeight > 0 ? panelEl.offsetHeight : PANEL_EST_H
    setPos(computePanelPosition(anchor, h))
  }

  function positionSubPanel() {
    if (!panelEl || !submenu()) return
    const main = panelEl.getBoundingClientRect()
    const row = subAnchorEl?.getBoundingClientRect() ?? main
    const w = subPanelEl && subPanelEl.offsetWidth > 0 ? subPanelEl.offsetWidth : SUB_EST_W
    const h = subPanelEl && subPanelEl.offsetHeight > 0 ? subPanelEl.offsetHeight : SUB_EST_H
    setSubPos(computeSubPanelPosition(main, row, w, h))
  }

  createEffect(() => {
    if (!open()) {
      setSubmenu(null)
      return
    }
    positionPanel()
    queueMicrotask(() => positionPanel())
    requestAnimationFrame(() => positionPanel())
    const onResize = () => {
      positionPanel()
      positionSubPanel()
    }
    const onScroll = () => {
      positionPanel()
      positionSubPanel()
    }
    window.addEventListener("resize", onResize)
    window.addEventListener("scroll", onScroll, true)
    onCleanup(() => {
      window.removeEventListener("resize", onResize)
      window.removeEventListener("scroll", onScroll, true)
    })
  })

  createEffect(() => {
    if (!open() || !submenu()) return
    positionSubPanel()
    queueMicrotask(() => positionSubPanel())
    requestAnimationFrame(() => positionSubPanel())
  })

  createEffect(() => {
    if (!open()) return
    void submenu()
    void props.styleChoice()
    queueMicrotask(() => {
      positionPanel()
      positionSubPanel()
    })
    requestAnimationFrame(() => {
      positionPanel()
      positionSubPanel()
    })
  })

  function toggleSub(key: SubmenuKey, row: HTMLButtonElement) {
    subAnchorEl = row
    setSubmenu((s) => (s === key ? null : key))
  }

  createEffect(() => {
    if (!open()) return
    const onPointerDown = (e: PointerEvent) => {
      const t = e.target
      if (!(t instanceof Node)) return
      if (anchorEl?.contains(t)) return
      if (panelEl?.contains(t)) return
      if (subPanelEl?.contains(t)) return
      setOpen(false)
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return
      if (submenu()) {
        setSubmenu(null)
      } else {
        setOpen(false)
      }
    }
    document.addEventListener("pointerdown", onPointerDown, true)
    document.addEventListener("keydown", onKeyDown)
    onCleanup(() => {
      document.removeEventListener("pointerdown", onPointerDown, true)
      document.removeEventListener("keydown", onKeyDown)
    })
  })

  return (
    <>
      <Tooltip
        content={<ComposerAddMenuTriggerHint />}
        placement="top"
        openDelay={320}
        closeDelay={80}
        gutter={10}
        suppress={open()}
        class="inline-flex shrink-0"
        panelClass="webui-message-action-tooltip webui-composer-add-menu-hint"
      >
        <button
          type="button"
          ref={(el) => {
            anchorEl = el ?? undefined
          }}
          class="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-subtle-foreground transition-colors hover:bg-[color:var(--webui-hover-subtle)] hover:text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-border disabled:cursor-not-allowed disabled:opacity-40"
          disabled={props.disabled}
          aria-label="Add to chat"
          aria-haspopup="menu"
          aria-expanded={open()}
          id="webui-composer-add-menu-trigger"
          onClick={() => {
            if (props.disabled) return
            if (open()) {
              setOpen(false)
            } else {
              positionPanel()
              setOpen(true)
            }
          }}
        >
          <SolarAddCircle size={20} />
        </button>
      </Tooltip>

      <Show when={open()}>
        <Portal>
          <div
            ref={(el) => {
              panelEl = el ?? undefined
            }}
            role="menu"
            aria-labelledby="webui-composer-add-menu-trigger"
            data-testid="composer-add-menu"
            class={PANEL_CLASS}
            style={{
              position: "fixed",
              top: `${pos().top}px`,
              left: `${pos().left}px`,
              "z-index": String(Z_MAIN),
            }}
          >
            <button
              type="button"
              role="menuitem"
              class={ROW}
              onClick={() => {
                props.onAddFiles()
                setOpen(false)
              }}
            >
              <MenuGlyph body={ICON_PAPERCLIP} />
              <span class="flex-1 text-left">{COMPOSER_ADD_MENU_LABELS.files}</span>
            </button>

            <button
              type="button"
              role="menuitem"
              class={[ROW, submenu() === "project" ? ROW_SUBMENU_OPEN : ""].filter(Boolean).join(" ")}
              aria-expanded={submenu() === "project"}
              aria-haspopup="menu"
              onClick={(e) => toggleSub("project", e.currentTarget)}
            >
              <MenuGlyph body={ICON_WIDGET_5} />
              <span class="flex-1 text-left">{COMPOSER_ADD_MENU_LABELS.project}</span>
              <MenuGlyph body={ICON_CHEVRON_RIGHT} class="ml-auto shrink-0 opacity-50" size={14} />
            </button>

            <div class="my-1.5 h-px border-0 bg-border" />

            <button
              type="button"
              role="menuitem"
              class={[ROW, submenu() === "style" ? ROW_SUBMENU_OPEN : ""].filter(Boolean).join(" ")}
              aria-expanded={submenu() === "style"}
              aria-haspopup="menu"
              onClick={(e) => toggleSub("style", e.currentTarget)}
            >
              <MenuGlyph body={ICON_PEN} />
              <span class="flex-1 text-left">{COMPOSER_ADD_MENU_LABELS.style}</span>
              <MenuGlyph body={ICON_CHEVRON_RIGHT} class="ml-auto shrink-0 opacity-50" size={14} />
            </button>
          </div>
        </Portal>
      </Show>

      <Show when={open() && submenu() !== null}>
        <Portal>
          <div
            ref={(el) => {
              subPanelEl = el ?? undefined
            }}
            role="menu"
            data-testid="composer-add-submenu"
            class={SUB_PANEL_CLASS}
            style={{
              position: "fixed",
              top: `${subPos().top}px`,
              left: `${subPos().left}px`,
              "z-index": String(Z_SUB),
            }}
            aria-label={submenu() === "project" ? COMPOSER_ADD_MENU_LABELS.project : COMPOSER_ADD_MENU_LABELS.style}
          >
            <Show when={submenu() === "project"}>
              <Show when={props.projects.length === 0}>
                <div class={`${ROW} cursor-default text-subtle-foreground`}>No projects yet</div>
              </Show>
              <For each={props.projects}>
                {(p) => (
                  <div class={`${ROW} cursor-default text-subtle-foreground`} title={p.name}>
                    <MenuGlyph body={ICON_WIDGET_5} size={14} />
                    <span class="min-w-0 flex-1 truncate text-left">{p.name}</span>
                  </div>
                )}
              </For>
              <button
                type="button"
                role="menuitem"
                class={ROW}
                onClick={() => {
                  const name = window.prompt("Project name")
                  if (name === null) return
                  const trimmed = name.trim()
                  if (trimmed.length > 0) props.onCreateProject(trimmed)
                }}
              >
                <MenuGlyph body={ICON_WIDGET_5} size={14} />
                <span class="flex-1 text-left">Create project…</span>
              </button>
            </Show>

            <Show when={submenu() === "style"}>
              <For each={[...COMPOSER_STYLE_OPTIONS]}>
                {(opt) => (
                  <button
                    type="button"
                    role="menuitemradio"
                    aria-checked={props.styleChoice() === opt.value}
                    class={`${ROW} ${props.styleChoice() === opt.value ? "text-link" : ""}`}
                    onClick={() => {
                      props.setStyleChoice(opt.value)
                    }}
                  >
                    <MenuGlyph
                      body={ICON_PEN}
                      size={14}
                      class={props.styleChoice() === opt.value ? "text-link" : undefined}
                    />
                    <span class="flex-1 text-left">{opt.label}</span>
                    <Show when={props.styleChoice() === opt.value}>
                      <span class="ml-auto text-link" aria-hidden="true">
                        ✓
                      </span>
                    </Show>
                  </button>
                )}
              </For>
            </Show>
          </div>
        </Portal>
      </Show>
    </>
  )
}
