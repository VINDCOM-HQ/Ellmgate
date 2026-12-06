import { Match, Show, Switch } from "solid-js"
import { useKitStrings } from "../../../providers/kit-strings"
import { Button } from "../../controls/button"
import { Icon } from "../../display/icon"
import { Spinner } from "../../feedback/spinner"
import { clip, readableError } from "./turn-text"

export type RetryState = { readonly attempt: number; readonly message: string; readonly next?: string }

export function TurnProgress(props: {
  working: boolean
  compacting: boolean
  expanded?: boolean
  expandable: boolean
  status?: string
  retry?: RetryState
  retrySeconds: number
  elapsed: string
  onToggle?: () => void
}) {
  const i18n = useKitStrings()
  return (
    <div data-slot="turn-reply-toggle">
      <Button
        data-slot="turn-fold-label"
        data-expandable={props.expandable}
        look="quiet"
        size="sm"
        aria-expanded={props.expanded}
        onClick={() => props.onToggle?.()}
      >
        <Show
          when={props.working}
          fallback={
            <span data-slot="turn-toggle-icon" data-open={props.expanded ? "" : undefined}>
              <Icon name="chevron-right" size="sm" />
            </span>
          }
        >
          <Spinner />
        </Show>
        <Switch>
          <Match when={props.retry}>
            {(retry) => (
              <>
                <span data-slot="turn-retry-text">{clip(readableError(retry().message), 60)}</span>
                <span data-slot="turn-retry-wait">
                  · {i18n.t("kit.retry.now")}
                  {props.retrySeconds > 0 ? ` ${i18n.t("kit.retry.wait", { seconds: props.retrySeconds })}` : ""}
                </span>
                <span data-slot="turn-retry-count">(#{retry().attempt})</span>
              </>
            )}
          </Match>
          <Match when={props.compacting}>
            <span data-slot="turn-status">{i18n.t("kit.progress.compacting")}</span>
          </Match>
          <Match when={props.working}>
            <span data-slot="turn-status">{props.status ?? i18n.t("kit.progress.deciding")}</span>
          </Match>
          <Match when={true}>
            <span data-slot="turn-status">{i18n.t(props.expanded ? "kit.steps.hide" : "kit.steps.show")}</span>
          </Match>
        </Switch>
        <span aria-hidden="true">·</span>
        <span aria-live="off">{props.elapsed}</span>
      </Button>
    </div>
  )
}
