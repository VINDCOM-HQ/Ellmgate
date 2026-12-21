import { createMemo, For, Match, Show, Switch } from "solid-js"
import type { HarnessTriggerEvent } from "@ellmgate-ai/sdk"
import { Icon } from "@ellmgate-ai/ui/display/icon"
import { NAME_MARK, attemptLabel, requestOrigins, splitAtName, type LabelledRequest, type RequestOrigin } from "./request-origin"

type Translate = (key: string, vars?: Record<string, string | number | boolean>) => string

export const triggerEventKey = (event: HarnessTriggerEvent) => `chat.harness.event.${event}`

export function attemptText(index: number, t: Translate) {
  const label = attemptLabel(index)
  return t(label.key, label.vars)
}

function NamedLine(props: { sentenceKey: string; name: string; event: HarnessTriggerEvent; t: Translate }) {
  const parts = createMemo(() =>
    splitAtName(props.t(props.sentenceKey, { name: NAME_MARK, event: props.t(triggerEventKey(props.event)) })),
  )
  return (
    <>
      {parts().before}
      <code class="font-mono text-foreground">{props.name}</code>
      {parts().after}
    </>
  )
}

function OriginText(props: { origin: RequestOrigin; t: Translate }) {
  return (
    <Switch>
      <Match when={props.origin.kind === "probe" && props.origin}>
        {(probe) => attemptText(probe().index, props.t)}
      </Match>
      <Match when={props.origin.kind === "check" && props.origin}>
        {(check) => <NamedLine sentenceKey="chat.harness.check" name={check().name} event={check().event} t={props.t} />}
      </Match>
      <Match when={props.origin.kind === "reviewer" && props.origin}>
        {(reviewer) => (
          <NamedLine sentenceKey="chat.harness.reviewer" name={reviewer().name} event={reviewer().event} t={props.t} />
        )}
      </Match>
    </Switch>
  )
}

export function RequestOriginLines(props: { request: LabelledRequest; t: Translate }) {
  const origins = createMemo(() => requestOrigins(props.request))
  return (
    <Show when={origins().length > 0}>
      <ul data-slot="request-origin" class="grid gap-1 px-3 pt-2 type-body-sm text-muted-foreground">
        <For each={origins()}>
          {(origin) => (
            <li data-origin={origin.kind} class="flex items-start gap-2">
              <Icon
                name={origin.kind === "probe" ? "refresh" : "checklist"}
                size="sm"
                class="mt-0.5 shrink-0"
                aria-hidden="true"
              />
              <span class="min-w-0 break-words">
                <OriginText origin={origin} t={props.t} />
              </span>
            </li>
          )}
        </For>
      </ul>
    </Show>
  )
}
