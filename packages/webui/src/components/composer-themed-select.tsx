import type { JSX } from "solid-js"
import { For, Show, createEffect, createMemo, createSignal, onCleanup } from "solid-js"
import { Portal } from "solid-js/web"
import {
  COMPOSER_DROPDOWN_PANEL_CLASS,
  COMPOSER_DROPDOWN_PANEL_SCROLL_CLASS,
  COMPOSER_DROPDOWN_ROW_CLASS,
  composerDropdownPlacementClassList,
  composerDropdownRowSelectedClass,
  type ComposerDropdownPlacement,
} from "@/components/composer-dropdown-placement"
import { useComposerDropdownHost } from "@/components/composer-dropdown-host"
import {
  measureComposerSelectMenuScroll,
  type ComposerSelectMenuScrollMetrics,
} from "@/components/composer-select-menu-scroll"
import { useComposerDropdownPosition } from "@/components/use-composer-dropdown-position"

export type ComposerThemedOption = { value: string; label: string; leading?: () => JSX.Element }

export type ComposerThemedGroup = {
  label: string
  options: ComposerThemedOption[]
}

export type ComposerThemedSelectProps = {
  value: string
  onChange: (value: string) => void
  groups: ComposerThemedGroup[]
  ariaLabel: string
  hideSelectedLabel?: boolean
}

export function ComposerThemedSelect(props: ComposerThemedSelectProps): JSX.Element {
  let rootEl: HTMLDivElement | undefined
  let triggerEl: HTMLButtonElement | undefined
  let panelEl: HTMLDivElement | undefined
  let listScrollEl: HTMLDivElement | undefined
  const dropdownHost = useComposerDropdownHost()

  const [open, setOpen] = createSignal(false)
  const [placement, setPlacement] = createSignal<ComposerDropdownPlacement>("below")
  const [menuLeftPx, setMenuLeftPx] = createSignal(0)
  const [scrollMetrics, setScrollMetrics] = createSignal<ComposerSelectMenuScrollMetrics>({
    scrollable: false,
    thumbTopPercent: 0,
    thumbHeightPercent: 100,
    atTop: true,
    atBottom: true,
  })

  const flatOptions = createMemo(() => {
    const out: ComposerThemedOption[] = []
    for (const g of props.groups) {
      for (const o of g.options) {
        out.push(o)
      }
    }
    return out
  })

  const selectedLabel = createMemo(() => {
    const v = props.value
    for (const o of flatOptions()) {
      if (o.value === v) return o.label
    }
    return flatOptions()[0]?.label ?? ""
  })

  const triggerAriaLabel = createMemo(() => {
    const selected = selectedLabel()
    if (!props.hideSelectedLabel || !selected) return props.ariaLabel
    return `${props.ariaLabel}: ${selected}`
  })

  function refreshScrollChrome() {
    const el = listScrollEl
    if (!el) return
    setScrollMetrics(measureComposerSelectMenuScroll(el))
  }

  function selectValue(next: string) {
    props.onChange(next)
    setOpen(false)
  }

  function dropdownContainer(): HTMLElement | undefined {
    return dropdownHost?.host() ?? rootEl
  }

  useComposerDropdownPosition({
    open,
    rootEl: dropdownContainer,
    triggerEl: () => triggerEl,
    panelEl: () => panelEl,
    setPlacement,
    setLeftPx: setMenuLeftPx,
  })

  createEffect(() => {
    if (!open()) return
    queueMicrotask(() => refreshScrollChrome())
    const el = listScrollEl
    if (!el) return
    const observer = new ResizeObserver(() => refreshScrollChrome())
    observer.observe(el)
    onCleanup(() => observer.disconnect())
  })

  createEffect(() => {
    if (!open()) return
    const onPointer = (e: PointerEvent) => {
      const t = e.target as Node | null
      const container = dropdownContainer()
      if (t && container?.contains(t)) return
      setOpen(false)
    }
    window.addEventListener("pointerdown", onPointer, true)
    onCleanup(() => window.removeEventListener("pointerdown", onPointer, true))
  })

  createEffect(() => {
    if (!open()) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false)
    }
    window.addEventListener("keydown", onKey)
    onCleanup(() => window.removeEventListener("keydown", onKey))
  })

  const OptionsPanel = () => (
    <div
      ref={(el) => {
        panelEl = el ?? undefined
      }}
      class={`${COMPOSER_DROPDOWN_PANEL_CLASS} ${COMPOSER_DROPDOWN_PANEL_SCROLL_CLASS}`}
      classList={composerDropdownPlacementClassList(placement())}
      role="listbox"
      aria-label={props.ariaLabel}
      onClick={(e) => e.stopPropagation()}
      style={{ left: `${menuLeftPx()}px` }}
    >
      <div class="webui-composer-select-menu">
        <div
          ref={(el) => {
            listScrollEl = el ?? undefined
            if (el) queueMicrotask(() => refreshScrollChrome())
          }}
          class="webui-composer-select-menu-list"
          onScroll={refreshScrollChrome}
          onWheel={(e) => e.stopPropagation()}
        >
          <For each={props.groups}>
            {(g, i) => (
              <div
                class="flex flex-col"
                classList={{
                  "mt-1 border-t border-border pt-1": i() > 0,
                }}
              >
                <Show when={g.label.trim().length > 0}>
                  <div class="px-3 pb-1 pt-1.5 text-11-medium uppercase tracking-wide text-subtle-foreground">
                    {g.label}
                  </div>
                </Show>
                <For each={g.options}>
                  {(o) => (
                    <button
                      type="button"
                      role="option"
                      aria-selected={o.value === props.value}
                      class={`${COMPOSER_DROPDOWN_ROW_CLASS} ${composerDropdownRowSelectedClass(o.value === props.value)}`}
                      onClick={() => selectValue(o.value)}
                    >
                      <Show when={o.leading}>{(leading) => leading()()}</Show>
                      <span class="min-w-0 flex-1 whitespace-nowrap">{o.label}</span>
                      <Show when={o.value === props.value}>
                        <span class="ml-auto shrink-0 text-link" aria-hidden="true">
                          ✓
                        </span>
                      </Show>
                    </button>
                  )}
                </For>
              </div>
            )}
          </For>
        </div>
        <Show when={scrollMetrics().scrollable}>
          <div class="webui-composer-select-scrollbar" aria-hidden="true">
            <div class="webui-composer-select-scrollbar-track">
              <div
                class="webui-composer-select-scrollbar-thumb"
                style={{
                  top: `${scrollMetrics().thumbTopPercent}%`,
                  height: `${scrollMetrics().thumbHeightPercent}%`,
                }}
              />
            </div>
          </div>
        </Show>
      </div>
    </div>
  )

  return (
    <div ref={(el) => (rootEl = el ?? undefined)} class="relative min-w-0 max-w-full">
      <button
        ref={(el) => {
          triggerEl = el ?? undefined
        }}
        type="button"
        class="webui-composer-dropdown-trigger flex min-w-0 max-w-full cursor-pointer items-center gap-1 border-0 bg-transparent text-left outline-none"
        classList={{
          "webui-composer-dropdown-trigger--value-hidden": !!props.hideSelectedLabel,
        }}
        aria-label={triggerAriaLabel()}
        title={props.hideSelectedLabel ? selectedLabel() : undefined}
        aria-expanded={open()}
        aria-haspopup="listbox"
        onClick={(e) => {
          e.stopPropagation()
          setOpen((o) => !o)
        }}
      >
        <Show when={!props.hideSelectedLabel} fallback={<span class="sr-only">{selectedLabel()}</span>}>
          <span class="min-w-0 truncate type-body-sm text-foreground">{selectedLabel()}</span>
        </Show>
      </button>
      <Show when={open()}>
        <Show when={dropdownHost?.host()} fallback={<OptionsPanel />}>
          <Portal mount={dropdownHost!.host()!}>
            <OptionsPanel />
          </Portal>
        </Show>
      </Show>
    </div>
  )
}
