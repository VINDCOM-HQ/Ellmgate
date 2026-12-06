import type { JSX } from "solid-js"
import { WebuiMessageActionTooltip } from "./webui-message-action-tooltip"

export function ComposerContextIndicatorIcon(props: { label: string; children: JSX.Element }) {
  return (
    <WebuiMessageActionTooltip label={props.label} placement="left">
      <span class="webui-chat-composer-context-indicators__icon" aria-label={props.label}>
        {props.children}
      </span>
    </WebuiMessageActionTooltip>
  )
}
