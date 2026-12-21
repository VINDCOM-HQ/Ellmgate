import { Show, type Component } from "solid-js"
import type { AgentProfile } from "@ellmgate-ai/sdk"
import { AgentDot } from "@ellmgate-ai/ui/display/agent-dot"
import { agentRoleAccent } from "@/utils/agent-accent"

export const AgentColorDot: Component<{ agent: AgentProfile | undefined }> = (props) => (
  <Show when={props.agent}>
    {(agent) => <AgentDot data-slot="agent-dot" color={agent().color} fallback={agentRoleAccent(agent().name)} />}
  </Show>
)

export const AgentPickerOption: Component<{ agent: AgentProfile | undefined }> = (props) => (
  <Show when={props.agent}>
    {(agent) => (
      <span class="flex min-w-0 items-start gap-2">
        <span class="flex h-[1lh] shrink-0 items-center">
          <AgentColorDot agent={agent()} />
        </span>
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
      </span>
    )}
  </Show>
)
