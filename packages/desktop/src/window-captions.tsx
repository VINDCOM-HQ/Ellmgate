import { onCleanup, onMount } from "solid-js"
import { WINDOW_CHROME_ATTRIBUTE } from "@ellmgate-ai/ui/primitives/window-chrome"
import { t } from "./l10n"
import { trackSnapTarget } from "./snap-target"
import { hoverOf } from "./snap-target-geometry"
import { windowChromeState } from "./window-chrome-state"

const GLYPHS = {
  minimize: "",
  maximize: "",
  restore: "",
  close: "",
} as const

const chromeMarker = { [WINDOW_CHROME_ATTRIBUTE]: "" }

type CaptionButtonProps = Readonly<{
  action: "minimize" | "maximize" | "close"
  label: string
  glyph: string
  hovered?: boolean
  pressed?: boolean
  ref?: (element: HTMLButtonElement) => void
  onPress: () => Promise<void>
}>

function CaptionButton(props: CaptionButtonProps) {
  return (
    <button
      ref={props.ref}
      type="button"
      tabIndex={-1}
      data-slot="caption-button"
      data-action={props.action}
      data-hovered={props.hovered ? "" : undefined}
      data-pressed={props.pressed ? "" : undefined}
      aria-label={props.label}
      title={props.label}
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => void props.onPress().catch(() => undefined)}
    >
      <span data-slot="caption-glyph" aria-hidden="true">
        {props.glyph}
      </span>
    </button>
  )
}

export function WindowCaptions(props: Readonly<{ snapTarget: boolean }>) {
  const chrome = windowChromeState()
  const hover = () => hoverOf(chrome.pointer())
  const anchor: { maximize?: HTMLButtonElement } = {}

  onMount(() => {
    if (!props.snapTarget || !anchor.maximize) return
    onCleanup(trackSnapTarget(anchor.maximize, chrome.setPointer))
  })

  return (
    <div {...chromeMarker} data-component="window-captions" data-inactive={chrome.focused() ? undefined : ""}>
      <CaptionButton
        action="minimize"
        label={t("desktop.window.minimize")}
        glyph={GLYPHS.minimize}
        onPress={() => chrome.win.minimize()}
      />
      <CaptionButton
        ref={(element) => (anchor.maximize = element)}
        action="maximize"
        label={chrome.maximized() ? t("desktop.window.restore") : t("desktop.window.maximize")}
        glyph={chrome.maximized() ? GLYPHS.restore : GLYPHS.maximize}
        hovered={hover().hovered}
        pressed={hover().pressed}
        onPress={() => chrome.win.toggleMaximize()}
      />
      <CaptionButton
        action="close"
        label={t("desktop.window.close")}
        glyph={GLYPHS.close}
        onPress={() => chrome.win.close()}
      />
    </div>
  )
}

export function WindowDragStrip(props: Readonly<{ whileOverlaid?: boolean }>) {
  return (
    <div
      {...chromeMarker}
      data-tauri-drag-region=""
      data-component="window-drag-strip"
      data-while-overlaid={props.whileOverlaid ? "" : undefined}
    />
  )
}

export function markCustomWindowFrame(root: HTMLElement): void {
  root.dataset.windowFrame = "custom"
}
