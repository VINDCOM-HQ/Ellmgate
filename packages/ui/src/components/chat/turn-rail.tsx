import { Tooltip as TooltipBase } from "@kobalte/core/tooltip"
import type { PromptMessage } from "@ellmgate-ai/sdk"
import { type ComponentProps, For, Show, splitProps } from "solid-js"
import { useKitStrings } from "../../providers/kit-strings"
import { ChangeCount } from "../files/change-count"

type RailDensity = "full" | "compact"

export type TurnRailProps = ComponentProps<"ul"> & {
  messages: PromptMessage[]
  current?: PromptMessage
  density: RailDensity
  onPick(message: PromptMessage): void
  labelFor?(message: PromptMessage): string | undefined
}

function activateOnKey(event: KeyboardEvent, activate: () => void) {
  if (!["Enter", " "].includes(event.key)) return
  event.preventDefault()
  activate()
}

function RailList(props: TurnRailProps) {
  const i18n = useKitStrings()
  const [own, passthrough] = splitProps(props, ["messages", "current", "density", "onPick", "labelFor"])
  const isCurrent = (message: PromptMessage) => message.id === own.current?.id || undefined
  const titleOf = (message: PromptMessage) =>
    own.labelFor?.(message) ?? message.summary?.title ?? i18n.t("kit.timeline.newPrompt")

  return (
    <ul {...passthrough} role="list" data-component="turn-rail" data-density={own.density}>
      <For each={own.messages}>
        {(message) => {
          const pick = () => own.onPick(message)
          return (
            <li data-slot="turn-rail-item">
              <Show
                when={own.density === "full"}
                fallback={
                  <div
                    role="button"
                    tabindex={0}
                    data-slot="turn-rail-tick"
                    data-active={isCurrent(message)}
                    onClick={pick}
                    onKeyDown={(event) => activateOnKey(event, pick)}
                  >
                    <span data-slot="turn-rail-tick-mark" />
                  </div>
                }
              >
                <button
                  type="button"
                  data-slot="turn-rail-jump"
                  onClick={pick}
                  onKeyDown={(event) => activateOnKey(event, pick)}
                >
                  <ChangeCount changes={message.summary?.changes ?? []} display="bars" />
                  <span data-slot="turn-rail-preview" data-active={isCurrent(message)}>
                    {titleOf(message)}
                  </span>
                </button>
              </Show>
            </li>
          )
        }}
      </For>
    </ul>
  )
}

export function TurnRail(props: TurnRailProps) {
  return (
    <Show when={props.density === "compact"} fallback={<RailList {...props} />}>
      <TooltipBase openDelay={0} closeDelay={300} placement="right-start" gutter={-40} shift={-10} overlap>
        <TooltipBase.Trigger as="div">
          <RailList {...props} />
        </TooltipBase.Trigger>
        <TooltipBase.Portal>
          <TooltipBase.Content data-slot="turn-rail-tip">
            <div data-slot="turn-rail-tip-body">
              <RailList {...props} density="full" class="" />
            </div>
          </TooltipBase.Content>
        </TooltipBase.Portal>
      </TooltipBase>
    </Show>
  )
}
