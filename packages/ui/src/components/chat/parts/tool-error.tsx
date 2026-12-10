import type { ToolStateFailure } from "../tool-state"
import { Show } from "solid-js"
import { Card } from "../../layout/card"
import { Icon } from "../../display/icon"
import { ToolCard } from "../tool-card"
import { useKitStrings } from "../../../providers/kit-strings"
import { describeToolError, shownToolError } from "./tool-error-view"

function PolicyDetail(props: { detail: string; label: string }) {
  return (
    <div data-component="call-frame" data-slot="part-error-detail">
      <ToolCard glyph="brain" startOpen={false} heading={{ label: props.label }}>
        <span data-slot="part-error-detail-text">{props.detail}</span>
      </ToolCard>
    </div>
  )
}

export function ToolError(props: { error: ToolStateFailure }) {
  const strings = useKitStrings()
  const shown = () => shownToolError(describeToolError(props.error), strings)
  const heading = () => shown().title
  return (
    <Card tone="error">
      <div data-component="call-error" data-denied={shown().denied}>
        <Icon name="circle-ban-sign" size="sm" />
        <Show when={heading()} fallback={<span data-slot="part-error-text">{shown().detail}</span>}>
          {(title) => (
            <div data-slot="part-error-body">
              <div data-slot="part-error-title">{title()}</div>
              <Show when={shown().detail}>
                <span data-slot="part-error-text">{shown().detail}</span>
              </Show>
              <Show when={shown().policyDetail}>
                {(detail) => <PolicyDetail detail={detail()} label={strings.t("kit.tool.refusal.detailLabel")} />}
              </Show>
            </div>
          )}
        </Show>
      </div>
    </Card>
  )
}
