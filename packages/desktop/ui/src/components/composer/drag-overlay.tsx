import { Show, type Component } from "solid-js"
import { Icon } from "@ellmgate-ai/ui/display/icon"

type PromptDragOverlayProps = {
  dragging: boolean
  label: string
}

export const PromptDragOverlay: Component<PromptDragOverlayProps> = (props) => (
  <Show when={props.dragging}>
    <div class="pointer-events-none absolute inset-0 z-10 grid place-items-center bg-card/90">
      <div class="flex flex-col items-center gap-2 text-muted-foreground">
        <Icon name="photo" class="size-8" />
        <span class="type-body">{props.label}</span>
      </div>
    </div>
  </Show>
)
