import { For, Show } from "solid-js"
import { Button } from "@ellmgate-ai/ui/controls/button"
import { Icon } from "@ellmgate-ai/ui/display/icon"
import { Chip } from "@ellmgate-ai/ui/feedback/chip"
import { triggerEventKey } from "./request-origin-lines"
import { outcomeTone, type TriggerResult } from "./trigger-results"

type Translate = (key: string, vars?: Record<string, string | number | boolean>) => string

function ResultRow(props: { result: TriggerResult; t: Translate; onOpenSession?: (sessionId: string) => void }) {
  const result = () => props.result
  return (
    <li
      data-slot="trigger-result"
      data-outcome={result().outcome}
      class="flex flex-wrap items-center gap-x-2 gap-y-0.5 px-3 py-1 type-body-sm"
    >
      <span class="text-muted-foreground">{props.t(`chat.trigger.action.${result().action}`)}</span>
      <Show when={result().action !== "remind" && result().name}>
        <code data-slot="trigger-name" class="font-mono text-foreground">
          {result().name}
        </code>
      </Show>
      <span class="text-muted-foreground">{props.t(triggerEventKey(result().event))}</span>
      <Chip data-slot="trigger-outcome" tone={outcomeTone(result().outcome)}>
        {props.t(`chat.trigger.outcome.${result().outcome}`)}
      </Chip>
      <Show when={result().exitCode !== undefined}>
        <span data-slot="trigger-exit-code" class="font-mono tabular-nums text-muted-foreground">
          {props.t("chat.trigger.exitCode", { code: result().exitCode ?? 0 })}
        </span>
      </Show>
      <Show when={result().childSessionId && props.onOpenSession ? result().childSessionId : undefined}>
        {(sessionId) => (
          <Button look="quiet" size="sm" data-action="open-reviewer" onClick={() => props.onOpenSession?.(sessionId())}>
            {props.t("chat.trigger.openReviewer")}
          </Button>
        )}
      </Show>
    </li>
  )
}

export function TriggerResultList(props: {
  results: readonly TriggerResult[]
  t: Translate
  onOpenSession?: (sessionId: string) => void
}) {
  return (
    <Show when={props.results.length > 0}>
      <section
        data-component="trigger-results"
        aria-label={props.t("chat.trigger.title")}
        class="mx-4 mt-2 rounded-lg border border-border bg-inset md:mx-6"
      >
        <h3 class="flex items-center gap-2 px-3 pt-2 type-label text-muted-foreground">
          <Icon name="checklist" size="sm" aria-hidden="true" />
          {props.t("chat.trigger.title")}
        </h3>
        <ul class="grid py-1">
          <For each={props.results}>
            {(result) => <ResultRow result={result} t={props.t} onOpenSession={props.onOpenSession} />}
          </For>
        </ul>
      </section>
    </Show>
  )
}
