import { createEffect, createSignal, Show } from "solid-js"
import { siteIcons, type SiteIconName } from "@/lib/site-icons"
import type { DemoAttachment, DemoTool, DemoTurn } from "@/data/product-demo-scenarios"

const DEMO_ICONS = {
  "arrow-left": '<path d="m12 19-7-7 7-7"/><path d="M19 12H5"/>',
  "arrow-right": '<path d="M5 12h14"/><path d="m12 5 7 7-7 7"/>',
  search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
  ban: '<circle cx="12" cy="12" r="10"/><path d="m4.9 4.9 14.2 14.2"/>',
  help: '<circle cx="12" cy="12" r="10"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><path d="M12 17h.01"/>',
  bot: '<path d="M12 8V4H8"/><rect width="16" height="12" x="4" y="8" rx="2"/><path d="M2 14h2"/><path d="M20 14h2"/><path d="M15 13v2"/><path d="M9 13v2"/>',
  sliders:
    '<path d="M21 4h-7"/><path d="M10 4H3"/><path d="M21 12h-9"/><path d="M8 12H3"/><path d="M21 20h-5"/><path d="M12 20H3"/><path d="M14 2v4"/><path d="M8 10v4"/><path d="M16 18v4"/>',
  gear: '<path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/>',
  "git-branch":
    '<line x1="6" x2="6" y1="3" y2="15"/><circle cx="18" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M18 9a9 9 0 0 1-9 9"/>',
  user: '<path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  "circle-x": '<circle cx="12" cy="12" r="10"/><path d="m15 9-6 6"/><path d="m9 9 6 6"/>',
  "circle-alert":
    '<circle cx="12" cy="12" r="10"/><line x1="12" x2="12" y1="8" y2="12"/><line x1="12" x2="12.01" y1="16" y2="16"/>',
  "triangle-alert":
    '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
  files:
    '<path d="M20 7h-3a2 2 0 0 1-2-2V2"/><path d="M9 18a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h7l4 4v10a2 2 0 0 1-2 2Z"/><path d="M3 7.6v12.8A1.6 1.6 0 0 0 4.6 22h9.8"/>',
  blocks:
    '<rect width="7" height="7" x="14" y="3" rx="1"/><path d="M10 21V8a1 1 0 0 0-1-1H4a1 1 0 0 0-1 1v12a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-5a1 1 0 0 0-1-1H3"/>',
  play: '<polygon points="6 3 20 12 6 21 6 3"/>',
  x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
  square: '<rect width="14" height="14" x="5" y="5" rx="2"/>',
  "chevron-right": '<path d="m9 18 6-6-6-6"/>',
  globe:
    '<circle cx="12" cy="12" r="10"/><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20"/><path d="M2 12h20"/>',
  ellipsis: '<circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/>',
  "circle-user":
    '<circle cx="12" cy="12" r="10"/><circle cx="12" cy="10" r="3"/><path d="M7 20.662V19a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2v1.662"/>',
} as const

type DemoIconName = keyof typeof DEMO_ICONS

export type IconName = SiteIconName | DemoIconName

export const MARK_SRC = "/logos/ELLMGATE_LOGO_TRANSPARENT.svg"

export type Phase = "home" | "session"

export interface StageProps {
  readonly events: readonly DemoTurn[]
  readonly typing: string
  readonly typingAttachment: DemoAttachment | null
  readonly isTyping: boolean
  readonly busy: boolean
  readonly tokens: number
  readonly phase: Phase
}

function isDemoIcon(name: IconName): name is DemoIconName {
  return name in DEMO_ICONS
}

function iconMarkup(name: IconName): string {
  return isDemoIcon(name) ? DEMO_ICONS[name] : siteIcons[name]
}

export function Icon(props: { name: IconName; size?: number; weight?: number; class?: string }) {
  return (
    <svg
      class={props.class}
      width={props.size ?? 18}
      height={props.size ?? 18}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width={props.weight ?? 1.75}
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
      innerHTML={iconMarkup(props.name)}
    />
  )
}

export function Caret(props: { show: boolean; class: string }) {
  return (
    <Show when={props.show}>
      <span class={`pd-caret ${props.class}`} />
    </Show>
  )
}

export function WindowDots() {
  return (
    <span class="pd-dots" aria-hidden="true">
      <span class="pd-dot pd-dot-close" />
      <span class="pd-dot pd-dot-min" />
      <span class="pd-dot pd-dot-max" />
    </span>
  )
}

export function capitalise(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1)
}

export function toolLabel(tool: DemoTool): string {
  return tool === "bash" ? "Shell" : capitalise(tool)
}

export const userTurn = (turn: DemoTurn) => (turn.kind === "user" ? turn : undefined)

export const assistantTurn = (turn: DemoTurn) => (turn.kind === "assistant" ? turn : undefined)

export const toolTurn = (turn: DemoTurn) => (turn.kind === "tool" ? turn : undefined)

export const limitTurn = (turn: DemoTurn) => (turn.kind === "limit" ? turn : undefined)

export function activeLimit(events: readonly DemoTurn[]) {
  const last = events.at(-1)
  return last ? limitTurn(last) : undefined
}

export function createFollow(track: () => unknown): (node: HTMLElement) => void {
  const [node, setNode] = createSignal<HTMLElement>()
  createEffect(() => {
    track()
    const element = node()
    if (element) requestAnimationFrame(() => element.scrollTo({ top: element.scrollHeight }))
  })
  return (element: HTMLElement) => {
    setNode(() => element)
  }
}

export function awaitingReply(props: StageProps): boolean {
  return props.busy && props.events.at(-1)?.kind === "user"
}
