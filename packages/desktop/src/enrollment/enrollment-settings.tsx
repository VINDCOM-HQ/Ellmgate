import { createResource, createSignal, Match, Show, Switch } from "solid-js"
import { Button } from "@ellmgate-ai/ui/controls/button"
import type { EngineEnrollment } from "@vindcom/platform-core/enrollment/engine-enrollment"
import { EnrollmentTarget } from "@vindcom/platform-core/enrollment/enrollment-target"
import { t } from "../l10n"
import { EnrollmentForm } from "./enrollment-form"
import { enrollmentErrorKey, enrollmentStateKey, userKeySummary } from "./messages"
import { desktopEnrollment, relaunchDesktop, showEnrollmentNotice } from "./service"

const STATE_CLASS = {
  enrolled: "text-success",
  pending: "text-warning",
  mismatch: "text-warning",
  revoked: "text-destructive",
  unenrolled: "text-muted-foreground",
} as const

function Field(props: { readonly label: string; readonly value: string | undefined; readonly mono?: boolean }) {
  return (
    <Show when={props.value}>
      <div class="flex flex-col gap-0.5">
        <dt class="type-body-sm text-muted-foreground">{props.label}</dt>
        <dd classList={{ "type-label text-foreground break-all": true, "font-mono tracking-wider": props.mono }}>
          {props.value}
        </dd>
      </div>
    </Show>
  )
}

function sourceLabel(source: EngineEnrollment.Status["source"]): string | undefined {
  if (source === "mdm") return t("desktop.enrollment.source.mdm")
  if (source === "user") return t("desktop.enrollment.source.user")
  return undefined
}

function UnenrollAction(props: { readonly onUnenroll: () => Promise<void> }) {
  const [confirming, setConfirming] = createSignal(false)
  const [working, setWorking] = createSignal(false)

  const commit = async () => {
    setWorking(true)
    try {
      await props.onUnenroll()
    } finally {
      setWorking(false)
      setConfirming(false)
    }
  }

  return (
    <div class="flex flex-col gap-2">
      <p class="type-body text-muted-foreground">{t("desktop.enrollment.unenroll.body")}</p>
      <Show
        when={confirming()}
        fallback={
          <div>
            <Button
              look="quiet"
              class="text-destructive"
              onClick={() => setConfirming(true)}
              data-action="enrollment-unenroll"
            >
              {t("desktop.enrollment.unenroll.action")}
            </Button>
          </div>
        }
      >
        <div class="flex gap-2">
          <Button look="quiet" onClick={() => setConfirming(false)} disabled={working()}>
            {t("desktop.enrollment.unenroll.cancel")}
          </Button>
          <Button
            look="outlined"
            class="text-destructive border-destructive"
            onClick={() => void commit()}
            disabled={working()}
            data-action="enrollment-unenroll-confirm"
          >
            {t("desktop.enrollment.unenroll.confirm")}
          </Button>
        </div>
      </Show>
    </div>
  )
}

function StatusCard(props: { readonly status: EngineEnrollment.Status }) {
  const fingerprint = () => {
    const value = props.status.deploymentFingerprint
    return value ? (EnrollmentTarget.formatFingerprint(value) ?? undefined) : undefined
  }
  return (
    <dl class="bg-raised border border-border rounded-lg p-4 flex flex-col gap-3">
      <div class="flex flex-col gap-0.5">
        <dt class="type-body-sm text-muted-foreground">{t("desktop.enrollment.field.state")}</dt>
        <dd class={`type-label ${STATE_CLASS[props.status.state]}`} data-slot="enrollment-state">
          {t(enrollmentStateKey(props.status.state))}
        </dd>
      </div>
      <Field label={t("desktop.enrollment.field.console")} value={props.status.consoleHost} />
      <Field label={t("desktop.enrollment.field.fingerprint")} value={fingerprint()} mono />
      <Field label={t("desktop.enrollment.field.source")} value={sourceLabel(props.status.source)} />
      <Field label={t("desktop.enrollment.field.enrolledAt")} value={props.status.enrolledAt} />
      <Show when={userKeySummary(props.status.userKey)}>
        {(summary) => (
          <div class="flex flex-col gap-0.5" data-slot="enrollment-device-key">
            <dt class="type-body-sm text-muted-foreground">{t("desktop.enrollment.field.deviceKey")}</dt>
            <dd class={`type-label ${summary().tone}`}>{t(summary().key)}</dd>
            <Show when={summary().attestedMinutes !== undefined}>
              <dd class="type-body-sm text-muted-foreground">
                {t("desktop.enrollment.userKey.attested", { minutes: String(summary().attestedMinutes) })}
              </dd>
            </Show>
          </div>
        )}
      </Show>
    </dl>
  )
}

export function EnrollmentSettings() {
  const [result, { refetch }] = createResource(() => desktopEnrollment.status())

  const status = () => {
    const value = result()
    return value?.ok ? value.value : null
  }

  const failureKey = () => {
    const value = result()
    return value && !value.ok ? enrollmentErrorKey(value.code) : null
  }

  const unenroll = async () => {
    const outcome = await desktopEnrollment.unenroll("user")
    if (outcome.ok) {
      await relaunchDesktop()
      return
    }
    showEnrollmentNotice({ tone: "error", key: enrollmentErrorKey(outcome.code) })
    void refetch()
  }

  return (
    <div class="flex flex-col gap-6 px-4 py-4" data-component="enrollment-settings">
      <div class="flex flex-col gap-1">
        <h2 class="type-title text-foreground">{t("desktop.enrollment.title")}</h2>
        <p class="type-body text-muted-foreground">{t("desktop.enrollment.description")}</p>
      </div>
      <Switch>
        <Match when={result.loading}>
          <p class="type-body text-muted-foreground">{t("desktop.enrollment.loading")}</p>
        </Match>
        <Match when={failureKey()}>{(key) => <p class="type-body text-destructive">{t(key())}</p>}</Match>
        <Match when={status()}>
          {(current) => (
            <div class="flex flex-col gap-4">
              <StatusCard status={current()} />
              <Show when={current().state === "mismatch"}>
                <p class="type-body text-warning">{t("desktop.enrollment.mismatch.help")}</p>
              </Show>
              <Show when={current().state === "revoked"}>
                <p class="type-body text-destructive">{t("desktop.enrollment.revoked.help")}</p>
              </Show>
              <Show when={current().state === "unenrolled" || current().state === "revoked"}>
                <EnrollmentForm />
              </Show>
              <Show when={current().source === "mdm"}>
                <p class="type-body text-muted-foreground">{t("desktop.enrollment.unenroll.managed")}</p>
              </Show>
              <Show when={current().source === "user" && current().state !== "unenrolled"}>
                <UnenrollAction onUnenroll={unenroll} />
              </Show>
            </div>
          )}
        </Match>
      </Switch>
    </div>
  )
}
