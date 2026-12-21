import { For, Show } from "solid-js"
import type { HarnessLesson } from "@ellmgate-ai/sdk"
import { Button } from "@ellmgate-ai/ui/controls/button"
import { GlyphButton } from "@ellmgate-ai/ui/controls/glyph-button"
import { Icon } from "@ellmgate-ai/ui/display/icon"
import { Chip } from "@ellmgate-ai/ui/feedback/chip"
import { attemptTone, type LoopView } from "./improvement"
import { displayText } from "./request-origin"
import { attemptText } from "./request-origin-lines"
import type { LessonDecision } from "./use-session-harness"

type Translate = (key: string, vars?: Record<string, string | number | boolean>) => string

const PROBE_STATUS_KEY = {
  waiting: "chat.subAgents.status.queued",
  running: "chat.subAgents.status.running",
  finished: "chat.subAgents.status.finished",
  failed: "chat.subAgents.status.failed",
  stopped: "chat.subAgents.status.stopped",
} as const

function SpendMeter(props: { loop: LoopView; t: Translate }) {
  return (
    <div class="grid gap-1 px-3 pb-2">
      <div class="flex items-center justify-between type-body-sm text-muted-foreground">
        <span id="improvement-spend-label">{props.t("chat.improve.spendLabel")}</span>
        <span data-slot="improvement-spend" class="font-mono tabular-nums text-foreground">
          {props.t("chat.improve.spend", { spent: props.loop.spent, ceiling: props.loop.ceiling })}
        </span>
      </div>
      <div
        role="meter"
        aria-labelledby="improvement-spend-label"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={props.loop.percent}
        aria-valuetext={props.t("chat.improve.spend", { spent: props.loop.spent, ceiling: props.loop.ceiling })}
        class="h-1.5 overflow-hidden rounded-full bg-inset"
      >
        <div
          class="h-full rounded-full transition-[width] duration-200 motion-reduce:transition-none"
          classList={{ "bg-primary": props.loop.percent < 90, "bg-warning": props.loop.percent >= 90 }}
          style={{ width: `${props.loop.percent}%` }}
        />
      </div>
    </div>
  )
}

function Attempts(props: { loop: LoopView; t: Translate }) {
  return (
    <Show when={props.loop.attempts.length > 0}>
      <ol data-slot="improvement-attempts" class="grid gap-0.5 px-3 pb-2">
        <For each={props.loop.attempts}>
          {(attempt) => (
            <li data-slot="improvement-attempt" data-status={attempt.status} class="flex items-center gap-2 type-body-sm">
              <span class="text-foreground">{attemptText(attempt.index, props.t)}</span>
              <Chip tone={attemptTone(attempt.status)}>{props.t(PROBE_STATUS_KEY[attempt.status])}</Chip>
              <span class="ml-auto font-mono tabular-nums text-muted-foreground">{attempt.cost}</span>
            </li>
          )}
        </For>
      </ol>
    </Show>
  )
}

function PendingLesson(props: {
  lesson: HarnessLesson
  busy: boolean
  t: Translate
  onDecide: (decision: LessonDecision) => void
  onManage: () => void
}) {
  return (
    <section data-slot="pending-lesson" aria-labelledby="pending-lesson-title" class="grid gap-2 border-t border-border px-3 py-2">
      <h4 id="pending-lesson-title" class="type-label text-foreground">
        {props.t("chat.improve.lesson.title")}
      </h4>
      <p data-slot="pending-lesson-note" class="type-body text-foreground">
        {displayText(props.lesson.note) ?? ""}
      </p>
      <p class="type-body-sm text-muted-foreground">{props.t("chat.improve.lesson.body")}</p>
      <div role="group" aria-label={props.t("chat.improve.lesson.title")} class="flex flex-wrap items-center justify-end gap-2">
        <Button look="quiet" size="sm" data-action="manage-lessons" onClick={props.onManage}>
          {props.t("chat.improve.lessons")}
        </Button>
        <Button look="quiet" size="sm" data-action="discard-lesson" disabled={props.busy} onClick={() => props.onDecide("discard")}>
          {props.t("chat.improve.lesson.discard")}
        </Button>
        <Button look="filled" size="sm" data-action="keep-lesson" disabled={props.busy} onClick={() => props.onDecide("keep")}>
          {props.t("chat.improve.lesson.keep")}
        </Button>
      </div>
    </section>
  )
}

export function ImprovementCard(props: {
  loop: LoopView
  lesson: HarnessLesson | undefined
  deciding: boolean
  t: Translate
  onDecide: (lesson: HarnessLesson, decision: LessonDecision) => void
  onDismiss: () => void
  onManageLessons: () => void
}) {
  return (
    <section
      data-component="improvement-progress"
      data-phase={props.loop.phase}
      aria-labelledby="improvement-title"
      class="mb-2 rounded-lg border border-border bg-raised"
    >
      <header class="flex items-center gap-2 px-3 py-1.5">
        <Icon name="refresh" size="sm" class="text-muted-foreground" aria-hidden="true" />
        <h3 id="improvement-title" class="type-label text-foreground">
          {props.t("chat.improve.title")}
        </h3>
        <span role="status" data-slot="improvement-phase" class="type-body-sm text-muted-foreground">
          {props.t(`chat.improve.phase.${props.loop.phase}`)}
        </span>
        <Show when={props.loop.finished && !props.lesson}>
          <GlyphButton
            glyph="close-small"
            look="quiet"
            class="ml-auto size-6"
            data-action="dismiss-improvement"
            aria-label={props.t("chat.improve.dismiss")}
            onClick={props.onDismiss}
          />
        </Show>
      </header>
      <Attempts loop={props.loop} t={props.t} />
      <SpendMeter loop={props.loop} t={props.t} />
      <Show when={props.lesson}>
        {(lesson) => (
          <PendingLesson
            lesson={lesson()}
            busy={props.deciding}
            t={props.t}
            onDecide={(decision) => props.onDecide(lesson(), decision)}
            onManage={props.onManageLessons}
          />
        )}
      </Show>
    </section>
  )
}
