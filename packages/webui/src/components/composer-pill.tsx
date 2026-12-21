import type { JSX } from "solid-js"
import { Show } from "solid-js"
import { SolarAltArrowDown, SolarCpu } from "@/components/solar-linear-icons"
import { LucideBot } from "@/components/lucide-icons"
import { AgentDot, agentHexColor } from "@ellmgate-ai/ui/display/agent-dot"
import { WebuiMessageActionTooltip } from "@/components/webui-message-action-tooltip"

export function ComposerModelIcon(props: { class?: string } = {}) {
  return <SolarCpu class={`h-[18px] w-[18px] shrink-0 ${props.class ?? "text-muted-foreground"}`.trim()} />
}

export function ComposerAgentIcon(props: { color?: string | null } = {}) {
  return (
    <span class="relative inline-flex shrink-0" data-slot="composer-agent-icon">
      <LucideBot class="h-[18px] w-[18px] shrink-0 text-muted-foreground" />
      <Show when={agentHexColor(props.color)}>
        {(color) => <AgentDot class="webui-composer-agent-badge" color={color()} />}
      </Show>
    </span>
  )
}

function ComposerChevron() {
  return (
    <SolarAltArrowDown class="pointer-events-none absolute right-1 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
  )
}

type ComposerPillProps = {
  icon: JSX.Element
  label: string
  children: JSX.Element
  class?: string
  title?: string
}

export function ComposerPill(props: ComposerPillProps) {
  const pill = (
    <label class={`webui-composer-pill ${props.class ?? ""}`}>
      {props.icon}
      <span class="webui-composer-pill-label shrink-0">{props.label}</span>
      <div class="relative min-w-0 max-w-full">
        {props.children}
        <ComposerChevron />
      </div>
    </label>
  )
  const hint = props.title?.trim()
  if (hint) {
    return (
      <WebuiMessageActionTooltip label={hint} placement="top">
        {pill}
      </WebuiMessageActionTooltip>
    )
  }
  return pill
}

type ComposerPillStaticProps = {
  icon: JSX.Element
  label: string
  children?: JSX.Element
  class?: string
  title?: string
}

export function ComposerPillStatic(props: ComposerPillStaticProps) {
  const pill = (
    <div class={`webui-composer-pill webui-composer-pill--static ${props.class ?? ""}`}>
      {props.icon}
      <span class="webui-composer-pill-label shrink-0">{props.label}</span>
      <Show when={props.children}>
        <span class="min-w-0 truncate type-body-sm text-muted-foreground">{props.children}</span>
      </Show>
    </div>
  )
  const hint = props.title?.trim()
  if (hint) {
    return (
      <WebuiMessageActionTooltip label={hint} placement="top">
        {pill}
      </WebuiMessageActionTooltip>
    )
  }
  return pill
}
