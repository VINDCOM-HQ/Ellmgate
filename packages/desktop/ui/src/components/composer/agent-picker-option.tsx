import { Show, type Component } from "solid-js"
import type { AgentProfile } from "@ellmgate-ai/sdk"

export const AgentPickerOption: Component<{ agent: AgentProfile | undefined }> = (props) => (
  <Show when={props.agent}>
    {(agent) => (
      <span class="flex min-w-0 flex-col">
        <span data-slot="agent-option-name" class="capitalize">
          {agent().name}
        </span>
        <Show when={agent().description}>
          {(description) => (
            <span data-slot="agent-option-description" class="type-body-sm text-muted-foreground normal-case">
              {description()}
            </span>
          )}
        </Show>
      </span>
    )}
  </Show>
)
