import { Show, createEffect, createSignal, on, onCleanup, onMount, type JSXElement, type ParentProps } from "solid-js"
import { Tooltip } from "@ellmgate-ai/ui/overlays/tooltip"
import { serverDisplayName } from "@/context/engine/engine-connection"
import type { ServerHealth } from "@/utils/server-health"

interface ServerRowProps extends ParentProps {
  url: string
  status?: ServerHealth
  class?: string
  nameClass?: string
  versionClass?: string
  dimmed?: boolean
  badge?: JSXElement
}

const overflows = (element: HTMLElement | undefined) => Boolean(element && element.scrollWidth > element.clientWidth)

function healthDot(status: ServerHealth | undefined) {
  if (status === undefined) return "bg-border"
  return status.healthy ? "bg-success" : "bg-destructive"
}

export function ServerRow(props: ServerRowProps) {
  const [clipped, setClipped] = createSignal(false)
  const labels: { name?: HTMLSpanElement; version?: HTMLSpanElement } = {}

  const measure = () => setClipped(overflows(labels.name) || overflows(labels.version))
  const measureNextFrame = () => {
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(measure)
    else measure()
  }

  createEffect(on(() => [props.url, props.status?.version], measureNextFrame))

  onMount(() => {
    measure()
    if (typeof window === "undefined") return
    window.addEventListener("resize", measure)
    onCleanup(() => window.removeEventListener("resize", measure))
  })

  const fullLabel = () => (
    <span class="flex items-center gap-2">
      <span>{serverDisplayName(props.url)}</span>
      <Show when={props.status?.version}>{(version) => <span class="text-inverse-foreground">{version()}</span>}</Show>
    </span>
  )

  return (
    <Tooltip content={fullLabel()} placement="top" suppress={!clipped()}>
      <div class={props.class} classList={{ "opacity-50": props.dimmed }}>
        <span class={`inline-block size-1.5 shrink-0 rounded-full ${healthDot(props.status)}`} />
        <span ref={labels.name} class={props.nameClass ?? "truncate"}>
          {serverDisplayName(props.url)}
        </span>
        <Show when={props.status?.version}>
          {(version) => (
            <span ref={labels.version} class={props.versionClass ?? "truncate type-body text-muted-foreground"}>
              {version()}
            </span>
          )}
        </Show>
        {props.badge}
        {props.children}
      </div>
    </Tooltip>
  )
}
