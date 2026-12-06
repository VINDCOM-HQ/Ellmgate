import { For, Show } from "solid-js"
import { Icon } from "@ellmgate-ai/ui/display/icon"
import { ServerRow } from "@/components/server/server-row"
import type { ServerHealth } from "@/utils/server-health"

export function ServerList(props: {
  urls: readonly string[]
  active: string | undefined
  preferred: string | undefined
  health: Readonly<Record<string, ServerHealth | undefined>>
  defaultLabel: string
  onPick: (url: string) => void
}) {
  return (
    <For each={props.urls}>
      {(url) => {
        const health = () => props.health[url]
        const unreachable = () => health()?.healthy === false
        return (
          <button
            type="button"
            class="flex items-center gap-2 w-full h-8 py-1.5 pl-3 pr-1.5 rounded-md text-left transition-colors"
            classList={{ "hover:bg-raised-hover": !unreachable(), "cursor-not-allowed": unreachable() }}
            aria-disabled={unreachable()}
            onClick={() => {
              if (!unreachable()) props.onPick(url)
            }}
          >
            <ServerRow
              url={url}
              status={health()}
              dimmed={unreachable()}
              class="flex items-center gap-2 w-full min-w-0"
              nameClass="truncate type-body text-foreground"
              versionClass="truncate type-body-sm text-muted-foreground"
              badge={
                <Show when={url === props.preferred}>
                  <span class="px-1.5 py-0.5 rounded-md bg-inset type-label-sm text-foreground">
                    {props.defaultLabel}
                  </span>
                </Show>
              }
            >
              <span class="flex-1" />
              <Show when={url === props.active}>
                <Icon name="check" size="sm" class="shrink-0 text-subtle-foreground" />
              </Show>
            </ServerRow>
          </button>
        )
      }}
    </For>
  )
}
