import { Show, createEffect, createMemo, createSignal, onCleanup, type Accessor, type JSX } from "solid-js"
import { ComposerPill } from "@/components/composer-pill"
import { ComposerDropdownHost, useComposerDropdownHost } from "@/components/composer-dropdown-host"
import {
  COMPOSER_DROPDOWN_PANEL_CLASS,
  COMPOSER_DROPDOWN_ROW_CLASS,
  composerDropdownPlacementClassList,
  composerDropdownRowSelectedClass,
  type ComposerDropdownPlacement,
} from "@/components/composer-dropdown-placement"
import { useComposerDropdownPosition } from "@/components/use-composer-dropdown-position"
import { SolarGlobal, SolarTuning2 } from "@/components/solar-linear-icons"
import type { WebSearchPolicyView } from "@/utils/composer-prompt-extras"

function ComposerToolsIcon() {
  return <SolarTuning2 class="h-[18px] w-[18px] shrink-0 text-muted-foreground" />
}

export type ComposerToolsMenuProps = {
  disabled: Accessor<boolean>
  webSearchPolicy?: WebSearchPolicyView
  webSearchEnabled: Accessor<boolean>
  setWebSearchEnabled: (enabled: boolean) => void
  renderExtensionSection?: () => JSX.Element
}

export function ComposerToolsMenu(props: ComposerToolsMenuProps) {
  return (
    <ComposerDropdownHost>
      <ComposerToolsMenuInner {...props} />
    </ComposerDropdownHost>
  )
}

function ComposerToolsMenuInner(props: ComposerToolsMenuProps) {
  let triggerEl: HTMLButtonElement | undefined
  let panelEl: HTMLDivElement | undefined
  const dropdownHost = useComposerDropdownHost()
  const [open, setOpen] = createSignal(false)
  const [placement, setPlacement] = createSignal<ComposerDropdownPlacement>("below")
  const [menuLeftPx, setMenuLeftPx] = createSignal(0)

  function dropdownContainer(): HTMLElement | undefined {
    return dropdownHost?.host()
  }

  const webSearchRowDisabled = createMemo(
    () => props.disabled() || (props.webSearchPolicy !== undefined && !props.webSearchPolicy.enabled),
  )

  useComposerDropdownPosition({
    open,
    rootEl: dropdownContainer,
    triggerEl: () => triggerEl,
    panelEl: () => panelEl,
    setPlacement,
    setLeftPx: setMenuLeftPx,
    estimatedPanelHeight: 260,
  })

  createEffect(() => {
    if (!open()) return
    const onPointer = (e: PointerEvent) => {
      const target = e.target as Node | null
      const container = dropdownContainer()
      if (target && container?.contains(target)) return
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

  return (
    <>
      <ComposerPill icon={<ComposerToolsIcon />} label="Tools" title="Web search and tool settings">
        <button
          ref={(el) => {
            triggerEl = el ?? undefined
          }}
          type="button"
          class="webui-composer-dropdown-trigger webui-composer-dropdown-trigger--value-hidden flex min-w-0 max-w-full cursor-pointer items-center border-0 bg-transparent text-left outline-none"
          aria-label="Tools"
          aria-expanded={open()}
          aria-haspopup="menu"
          disabled={props.disabled()}
          onClick={(e) => {
            e.stopPropagation()
            if (props.disabled()) return
            setOpen((value) => !value)
          }}
        />
      </ComposerPill>
      <Show when={open()}>
        <div
          ref={(el) => {
            panelEl = el ?? undefined
          }}
          class={COMPOSER_DROPDOWN_PANEL_CLASS}
          classList={composerDropdownPlacementClassList(placement())}
          role="menu"
          aria-label="Tools"
          onClick={(e) => e.stopPropagation()}
          style={{ left: `${menuLeftPx()}px` }}
        >
          <button
            type="button"
            role="menuitemcheckbox"
            aria-checked={props.webSearchEnabled()}
            disabled={webSearchRowDisabled()}
            title={
              props.webSearchPolicy && !props.webSearchPolicy.enabled
                ? "Web search is turned off in Admin Console (Integrations → Web Search)."
                : undefined
            }
            class={`${COMPOSER_DROPDOWN_ROW_CLASS} ${composerDropdownRowSelectedClass(props.webSearchEnabled() && !webSearchRowDisabled())} ${webSearchRowDisabled() ? "cursor-not-allowed opacity-50" : ""}`}
            onClick={() => {
              if (webSearchRowDisabled()) return
              props.setWebSearchEnabled(!props.webSearchEnabled())
            }}
          >
            <SolarGlobal
              size={16}
              class={
                props.webSearchEnabled() && !webSearchRowDisabled() ? "shrink-0 text-link" : "shrink-0 text-current"
              }
            />
            <span class="min-w-0 flex-1 whitespace-nowrap">Web search</span>
            <Show when={props.webSearchEnabled() && !webSearchRowDisabled()}>
              <span class="ml-auto shrink-0 text-link" aria-hidden="true">
                ✓
              </span>
            </Show>
          </button>

          {props.renderExtensionSection?.()}
        </div>
      </Show>
    </>
  )
}
