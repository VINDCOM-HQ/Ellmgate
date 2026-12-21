import { Show, type JSX } from "solid-js"
import { WebuiMessageActionTooltip } from "./webui-message-action-tooltip"

export function ComposerContextIndicatorIcon(props: { label: string; caption?: string; children: JSX.Element }) {
  return (
    <WebuiMessageActionTooltip label={props.label} placement="bottom">
      <span class="webui-chat-composer-context-indicators__icon" role="img" aria-label={props.label} tabIndex={0}>
        {props.children}
        <Show when={props.caption}><span class="webui-setting-caption">{props.caption}</span></Show>
      </span>
    </WebuiMessageActionTooltip>
  )
}
