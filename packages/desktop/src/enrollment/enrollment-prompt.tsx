import { Show } from "solid-js"
import { Button } from "@ellmgate-ai/ui/controls/button"
import { t } from "../l10n"
import { dismissEnrollmentNotice, enrollmentNotice } from "./service"

const TONE_CLASS = {
  error: "text-destructive",
  info: "text-muted-foreground",
} as const

export function EnrollmentPrompt() {
  return (
    <Show when={enrollmentNotice()}>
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
  )
}
