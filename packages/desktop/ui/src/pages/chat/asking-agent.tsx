import { Show } from "solid-js"
import { AgentDot } from "@ellmgate-ai/ui/display/agent-dot"
import { agentRoleAccent } from "@/utils/agent-accent"

type Translate = (key: string, vars?: Record<string, string | number | boolean>) => string

export function AskingAgent(props: { agent: string | undefined; t: Translate }) {
  return (
    <Show when={props.agent}>
      {(agent) => (
        <p data-slot="asking-agent" class="flex items-center gap-2 px-3 pt-2 type-body-sm text-muted-foreground">
          <AgentDot class="shrink-0" fallback={agentRoleAccent(agent())} />
          <span>{props.t("chat.subAgent.askedBy", { agent: agent() })}</span>
        </p>
      )}
    </Show>
  )
}
