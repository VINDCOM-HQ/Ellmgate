import { A } from "@solidjs/router"
import type { ParentProps } from "solid-js"

export function ReadingShell(props: ParentProps<{ backHref: string; backLabel: string }>) {
  return (
    <div class="webui-chat-theme min-h-dvh bg-card text-foreground">
      <header class="webui-workspace-bar">
        <A href={props.backHref} class="webui-reading-back">
          <span aria-hidden="true">←</span>
          {props.backLabel}
        </A>
      </header>
      <main class="mx-auto flex max-w-[min(100%,48rem)] flex-col gap-6 px-4 py-8 sm:px-6">
        {props.children}
      </main>
    </div>
  )
}
