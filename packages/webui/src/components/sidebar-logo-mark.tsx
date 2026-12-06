import type { Accessor } from "solid-js"
import { Show, createEffect, createSignal } from "solid-js"

export function SidebarLogoMark(props: {
  src: Accessor<string>
  decorative: boolean
  size?: "default" | "collapsed" | "sidebar" | "lg" | "hero" | "heroMark"
}) {
  const [broken, setBroken] = createSignal(false)
  createEffect(() => {
    void props.src()
    setBroken(false)
  })
  const boxClass = () => {
    if (props.size === "hero") return "h-auto w-auto max-w-[min(100%,18rem)]"
    if (props.size === "heroMark") return "h-[3.75rem] w-[3.75rem]"
    if (props.size === "sidebar") return "h-auto w-auto max-w-[12rem] min-w-0"
    if (props.size === "collapsed") return "h-9 w-9 rounded-lg"
    if (props.size === "lg") return "h-12 w-12"
    return "h-8 w-8"
  }
  const imgClass = () => {
    if (props.size === "hero") return "h-14 w-auto max-h-full max-w-full sm:h-16"
    if (props.size === "heroMark") return "h-full w-full max-h-full max-w-full"
    if (props.size === "sidebar") return "h-9 w-auto max-h-full max-w-full"
    if (props.size === "collapsed") return "h-8 w-8 max-h-full max-w-full"
    if (props.size === "lg") return "h-10 w-10 max-h-full max-w-full"
    return "h-6 w-6 max-h-full max-w-full"
  }
  const fallbackTextClass = () => {
    if (props.size === "hero") return "type-heading"
    if (props.size === "sidebar") return "type-title"
    if (props.size === "collapsed" || props.size === "heroMark") return "type-label-sm"
    if (props.size === "lg") return "type-title"
    return "text-14-semibold"
  }
  return (
    <div class={`flex shrink-0 items-center justify-center overflow-hidden rounded-lg ${boxClass()}`}>
      <Show
        when={!broken()}
        fallback={
          <span class={`text-foreground ${fallbackTextClass()}`} aria-hidden={props.decorative ? true : undefined}>
            E
          </span>
        }
      >
        <img
          src={props.src()}
          alt={props.decorative ? "" : "Ellmgate"}
          class={`object-contain ${imgClass()}`}
          draggable={false}
          loading="lazy"
          onError={() => setBroken(true)}
        />
      </Show>
    </div>
  )
}
