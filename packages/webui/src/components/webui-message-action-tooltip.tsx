import { Tooltip } from "@ellmgate-ai/ui/overlays/tooltip"
import type { JSX } from "solid-js"

type Props = {
  label: string
  children: JSX.Element
  placement?: "top" | "bottom" | "left" | "right"
  inactive?: boolean
}

export function WebuiMessageActionTooltip(props: Props) {
  return (
    <Tooltip
      content={props.label}
      placement={props.placement ?? "bottom"}
      openDelay={280}
      closeDelay={80}
      gutter={8}
      suppress={props.inactive}
      class="inline-flex shrink-0"
      panelClass="webui-message-action-tooltip"
    >
      {props.children}
    </Tooltip>
  )
}
