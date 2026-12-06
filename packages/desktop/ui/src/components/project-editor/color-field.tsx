import { For } from "solid-js"
import { Avatar } from "@ellmgate-ai/ui/display/avatar"
import { getAvatarColors } from "@/context/workbench/workbench"
import { AVATAR_COLOR_KEYS } from "@/context/workbench/avatar"

export function ColorField(props: {
  label: string
  selected: string
  fallbackName: string
  describe: (color: string) => string
  onPick: (color: string) => void
}) {
  return (
    <fieldset class="flex flex-col gap-2">
      <legend class="pb-2 type-label-sm text-muted-foreground">{props.label}</legend>
      <div class="flex gap-1.5">
        <For each={AVATAR_COLOR_KEYS}>
          {(color) => {
            const chosen = () => props.selected === color
            return (
              <button
                type="button"
                aria-label={props.describe(color)}
                aria-pressed={chosen()}
                class="flex items-center justify-center size-10 p-0.5 overflow-hidden rounded-lg bg-transparent cursor-default transition-colors hover:bg-hover"
                classList={{
                  "border-2 border-foreground": chosen(),
                  "border border-transparent hover:border-border": !chosen(),
                }}
                onClick={() => props.onPick(color)}
              >
                <Avatar name={props.fallbackName} {...getAvatarColors(color)} class="size-full rounded" />
              </button>
            )
          }}
        </For>
      </div>
    </fieldset>
  )
}
