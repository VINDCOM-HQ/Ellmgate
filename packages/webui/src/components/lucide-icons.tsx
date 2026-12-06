import type { JSX } from "solid-js"

type LucideIconProps = {
  class?: string
  size?: number
}

const BOT_BODY =
  '<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.5">' +
  '<path d="M12 8V4H8"/>' +
  '<rect width="16" height="12" x="4" y="8" rx="2"/>' +
  '<path d="M2 14h2m16 0h2m-7-1v2m-6-2v2"/>' +
  "</g>"

export function LucideBot(props: LucideIconProps): JSX.Element {
  return (
    <svg
      class={props.class}
      width={props.size ?? 18}
      height={props.size ?? 18}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      innerHTML={BOT_BODY}
    />
  )
}
