import { createSignal, For, onMount, Show } from "solid-js"
import { createStore } from "solid-js/store"
import { Button } from "@ellmgate-ai/ui/controls/button"
import { Chip } from "@ellmgate-ai/ui/feedback/chip"
import { showToast } from "@ellmgate-ai/ui/feedback/toast"
import { Dialog } from "@ellmgate-ai/ui/overlays/dialog"
import { useModalStack } from "@ellmgate-ai/ui/providers/modal-stack"
import { useDirectoryClient } from "@/context/engine/directory-client"
import { useLocale } from "@/context/locale/locale"
import { expiryDate, lessonRows, withoutLesson, type LessonRow, type LessonState } from "./lesson-rows"

type Translate = (key: string, vars?: Record<string, string | number | boolean>) => string

const STATE_TONE = { pending: "warning", kept: "success", retired: undefined } as const satisfies Record<
  LessonState,
  "warning" | "success" | undefined
>

type Busy = { readonly id?: string; readonly clearing?: boolean }

function LessonItem(props: {
  row: LessonRow
  busy: boolean
  locale: string
  t: Translate
  onKeep: () => void
  onDiscard: () => void
  onDelete: () => void
}) {
  return (
    <li data-slot="lesson-row" data-state={props.row.state} class="grid gap-1 rounded-md border border-border bg-raised px-3 py-2">
      <p class="type-body text-foreground">{props.row.note}</p>
      <div class="flex flex-wrap items-center gap-x-2 gap-y-1 type-body-sm text-muted-foreground">
        <Chip tone={STATE_TONE[props.row.state]}>{props.t(`lessons.state.${props.row.state}`)}</Chip>
        <span class="text-foreground">{props.row.persona}</span>
        <Show when={props.row.subject}>
          {(subject) => <code class="font-mono">{subject()}</code>}
        </Show>
        <span class="tabular-nums">{props.t("lessons.record", { wins: props.row.wins, losses: props.row.losses })}</span>
        <span>{props.t("lessons.expires", { date: expiryDate(props.row.expiresAt, props.locale) })}</span>
      </div>
      <div class="flex flex-wrap justify-end gap-2">
        <Show when={props.row.state === "pending"}>
          <Button look="quiet" size="sm" disabled={props.busy} data-action="lesson-discard" onClick={props.onDiscard}>
            {props.t("chat.improve.lesson.discard")}
          </Button>
          <Button look="outlined" size="sm" disabled={props.busy} data-action="lesson-keep" onClick={props.onKeep}>
            {props.t("chat.improve.lesson.keep")}
          </Button>
        </Show>
        <Show when={props.row.state !== "pending"}>
          <Button look="quiet" size="sm" disabled={props.busy} data-action="lesson-delete" onClick={props.onDelete}>
            {props.t("lessons.delete")}
          </Button>
        </Show>
      </div>
    </li>
  )
}

function ClearAll(props: { t: Translate; busy: boolean; onClear: () => void }) {
  const [confirming, setConfirming] = createSignal(false)
  return (
    <Show
      when={confirming()}
      fallback={
        <Button look="quiet" size="sm" data-action="lessons-clear" onClick={() => setConfirming(true)}>
          {props.t("lessons.clear")}
        </Button>
      }
    >
      <div role="alert" class="flex flex-wrap items-center gap-2 rounded-md border border-destructive bg-destructive-soft px-3 py-2">
        <span class="type-body-sm text-foreground">{props.t("lessons.clear.confirm")}</span>
        <Button look="quiet" size="sm" onClick={() => setConfirming(false)}>
          {props.t("shared.btn.cancel")}
        </Button>
        <Button look="outlined" size="sm" disabled={props.busy} data-action="lessons-clear-confirm" onClick={props.onClear}>
          {props.t("lessons.clear.go")}
        </Button>
      </div>
    </Show>
  )
}

export function DialogLessons() {
  const dirClient = useDirectoryClient()
  const dialog = useModalStack()
  const i18n = useLocale()
  const t = i18n.t as Translate
  const [state, setState] = createStore({ rows: [] as LessonRow[], loaded: false, failed: false, busy: {} as Busy })

  const load = async () => {
    try {
      const reply = await dirClient.client.listLessons()
      setState({ rows: lessonRows(reply.data?.data ?? []), loaded: true, failed: false })
    } catch {
      setState({ loaded: true, failed: true })
    }
  }
  onMount(() => void load())

  const act = async (id: string, call: () => Promise<unknown>, done: string) => {
    setState("busy", { id })
    try {
      await call()
      showToast({ tone: "success", title: t(done) })
      await load()
    } catch {
      showToast({ tone: "error", title: t("shared.state.requestFailed") })
    } finally {
      setState("busy", {})
    }
  }

  const clearAll = async () => {
    setState("busy", { clearing: true })
    try {
      await dirClient.client.clearLessons()
      setState("rows", [])
      showToast({ tone: "success", title: t("lessons.cleared") })
    } catch {
      showToast({ tone: "error", title: t("shared.state.requestFailed") })
    } finally {
      setState("busy", {})
    }
  }

  return (
    <Dialog title={t("lessons.heading")} size="lg">
      <section data-component="lessons-dialog" class="grid max-h-[640px] gap-3 px-4 pb-4">
        <p class="type-body-sm text-muted-foreground">{t("lessons.intro")}</p>
        <Show when={state.failed}>
          <p role="alert" class="type-body-sm text-foreground">
            {t("lessons.failed")}
          </p>
        </Show>
        <Show when={state.loaded && !state.failed && state.rows.length === 0}>
          <p data-slot="lessons-empty" class="py-6 text-center type-body text-muted-foreground">
            {t("lessons.none")}
          </p>
        </Show>
        <ul data-slot="lessons-list" class="grid gap-2 overflow-y-auto">
          <For each={state.rows}>
            {(row) => (
              <LessonItem
                row={row}
                busy={state.busy.id === row.id || !!state.busy.clearing}
                locale={i18n.locale()}
                t={t}
                onKeep={() => void act(row.id, () => dirClient.client.keepLesson({ lessonId: row.id }), "chat.improve.lesson.kept")}
                onDiscard={() =>
                  void act(row.id, () => dirClient.client.discardLesson({ lessonId: row.id }), "chat.improve.lesson.discarded")
                }
                onDelete={() => {
                  setState("rows", (rows) => withoutLesson(rows, row.id))
                  void act(row.id, () => dirClient.client.deleteLesson({ lessonId: row.id }), "lessons.deleted")
                }}
              />
            )}
          </For>
        </ul>
        <footer class="flex flex-wrap items-center justify-between gap-2 pt-1">
          <Show when={state.rows.length > 0} fallback={<span />}>
            <ClearAll t={t} busy={!!state.busy.clearing} onClear={() => void clearAll()} />
          </Show>
          <Button look="quiet" onClick={() => dialog.dismiss()}>
            {t("shared.btn.close")}
          </Button>
        </footer>
      </section>
    </Dialog>
  )
}
