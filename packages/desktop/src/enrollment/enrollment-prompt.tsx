import { For, Show, type ParentProps } from "solid-js"
import { Button } from "@ellmgate-ai/ui/controls/button"
import { t } from "../l10n"
import { enrollmentWarningKey } from "./messages"
import { desktopEnrollment, dismissEnrollmentNotice, enrollmentNotice, enrollmentPrompt } from "./service"

const TONE_CLASS = {
  success: "text-success",
  error: "text-destructive",
  info: "text-muted-foreground",
} as const

const hostPreview = () => enrollmentPrompt()?.preview ?? null

function PromptFrame(props: ParentProps) {
  return (
    <div
      data-blocks-window-bar=""
      class="fixed inset-0 z-[10000] flex items-center justify-center bg-black/70 backdrop-blur-sm"
      style={{ "pointer-events": "all" }}
      role="dialog"
      aria-modal="true"
      data-component="enrollment-prompt"
    >
      <div class="bg-raised border border-border rounded-xl p-8 max-w-md w-full flex flex-col gap-4">
        {props.children}
      </div>
    </div>
  )
}

function Actions(props: { readonly cancel: string; readonly accept: string }) {
  return (
    <div class="flex justify-end gap-2">
      <Button look="quiet" onClick={() => desktopEnrollment.answer(false)}>
        {props.cancel}
      </Button>
      <Button look="filled" onClick={() => desktopEnrollment.answer(true)}>
        {props.accept}
      </Button>
    </div>
  )
}

export function EnrollmentPrompt() {
  return (
    <>
      <Show when={hostPreview()}>
        {(preview) => (
          <PromptFrame>
            <h2 class="type-title text-foreground">{t("desktop.enrollment.host.title")}</h2>
            <p class="type-body text-muted-foreground">{t("desktop.enrollment.host.body")}</p>
            <code
              class="type-label text-foreground bg-inset border border-border rounded-md px-3 py-2 break-all"
              data-slot="enrollment-host"
            >
              {preview().host}
            </code>
            <For each={preview().warnings}>
              {(warning) => (
                <p class="type-body-sm text-warning" data-slot="enrollment-warning">
                  {t(enrollmentWarningKey(warning))}
                </p>
              )}
            </For>
            <Actions cancel={t("desktop.enrollment.host.cancel")} accept={t("desktop.enrollment.host.continue")} />
          </PromptFrame>
        )}
      </Show>
      <Show when={!enrollmentPrompt() && enrollmentNotice()}>
        {(notice) => (
          <div
            class="fixed bottom-4 right-4 z-[10000] max-w-sm bg-raised border border-border rounded-lg px-4 py-3 flex items-start gap-3"
            role="status"
            data-component="enrollment-notice"
          >
            <p class={`type-body ${TONE_CLASS[notice().tone]}`}>{t(notice().key)}</p>
            <Button look="quiet" size="sm" onClick={dismissEnrollmentNotice}>
              {t("desktop.enrollment.notice.dismiss")}
            </Button>
          </div>
        )}
      </Show>
    </>
  )
}
