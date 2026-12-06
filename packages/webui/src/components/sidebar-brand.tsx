import type { Accessor } from "solid-js"
import { Show, createSignal } from "solid-js"
import { SidebarLogoMark } from "@/components/sidebar-logo-mark"
import type { SidebarBrandSource } from "@/components/sidebar-brand-source"

function BrandWordmark(props: { mark: string; text: string }) {
  const [markBroken, setMarkBroken] = createSignal(false)
  return (
    <div class="flex h-9 min-w-0 items-center justify-start gap-1.5">
      <Show
        when={!markBroken()}
        fallback={
          <span
            class="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary text-primary-foreground type-label-sm"
            aria-hidden="true"
          >
            E
          </span>
        }
      >
        <img
          src={props.mark}
          alt=""
          class="h-9 w-9 shrink-0 object-contain"
          draggable={false}
          onError={() => setMarkBroken(true)}
        />
      </Show>
      <img
        src={props.text}
        alt="Ellmgate"
        class="h-[0.9rem] w-auto shrink-0 translate-y-1 object-contain"
        draggable={false}
      />
    </div>
  )
}

export function SidebarBrand(props: { source: Accessor<SidebarBrandSource> }) {
  const custom = () => {
    const source = props.source()
    return source.kind === "custom" ? source.src : null
  }
  const wordmark = () => {
    const source = props.source()
    return source.kind === "wordmark" ? source : null
  }
  return (
    <Show when={wordmark()} fallback={<SidebarLogoMark src={() => custom() ?? ""} decorative size="sidebar" />}>
      {(source) => <BrandWordmark mark={source().mark} text={source().text} />}
    </Show>
  )
}
