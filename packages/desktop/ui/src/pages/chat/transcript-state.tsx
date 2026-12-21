import { Show } from "solid-js"
import { Button } from "@ellmgate-ai/ui/controls/button"
import { Icon } from "@ellmgate-ai/ui/display/icon"
import { Spinner } from "@ellmgate-ai/ui/feedback/spinner"
import { useLocale } from "@/context/locale/locale"

export function TranscriptLoading() {
  const { t } = useLocale()
  return (
    <div class="flex size-full items-center justify-center pb-[var(--prompt-height,11.25rem)]" role="status">
      <div class="flex items-center gap-2.5 type-body text-muted-foreground">
        <Spinner class="size-4 text-primary-strong" />
        <span>{t("shared.state.loading")}</span>
      </div>
    </div>
  )
}

export function TranscriptUnavailable(props: {
  reason: string
  permanent?: boolean
  onRetry: () => void
  onNewChat?: () => void
}) {
  const { t } = useLocale()
  return (
    <div class="flex size-full items-center justify-center px-4 pb-[var(--prompt-height,11.25rem)]">
      <section
        role="alert"
        class="flex w-full max-w-md flex-col items-start gap-3 rounded-xl bg-card p-5 shadow-float"
        data-component="transcript-unavailable"
      >
        <span class="grid size-9 place-items-center rounded-lg bg-destructive-soft text-destructive">
          <Icon name="circle-alert" />
        </span>
        <div class="flex flex-col gap-1">
          <h2 class="type-title text-foreground">{t("session.load.failed")}</h2>
          <p class="type-body text-muted-foreground">{props.reason}</p>
        </div>
        <Show
          when={props.permanent && props.onNewChat}
          fallback={
            <Button look="filled" leadingIcon="refresh" onClick={() => props.onRetry()}>
              {t("shared.btn.retry")}
            </Button>
          }
        >
          {(startNew) => (
            <Button look="filled" leadingIcon="plus-small" onClick={() => startNew()()}>
              {t("nav.chats.start")}
            </Button>
          )}
        </Show>
      </section>
    </div>
  )
}
