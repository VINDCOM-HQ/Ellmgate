import { createEffect, Show, type JSX } from "solid-js"

export function SessionFolderGroup(props: {
  name?: string
  filter: string
  reveal?: { id: string }
  children: JSX.Element
}) {
  let group: HTMLDetailsElement | undefined
  createEffect(() => {
    if ((props.reveal || props.filter) && group) group.open = true
  })
  return (
    <Show when={props.name} fallback={props.children}>
      <details open ref={group} class="flex flex-col gap-0.5">
        <summary class="cursor-pointer rounded-md px-2 py-1.5 text-11-medium text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-[color:var(--webui-focus-ring)]">
          {props.name}
        </summary>
        <div class="ml-2 flex flex-col gap-0.5 border-l border-border pl-1">{props.children}</div>
      </details>
    </Show>
  )
}
