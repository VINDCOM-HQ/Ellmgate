import { createResource, Match, Show, Switch, type ParentProps } from "solid-js"
import { createStore } from "solid-js/store"
import { Dialog } from "@ellmgate-ai/ui/overlays/dialog"
import { Button } from "@ellmgate-ai/ui/controls/button"
import { Segmented } from "@ellmgate-ai/ui/controls/segmented"
import { TextField } from "@ellmgate-ai/ui/controls/text-field"
import { useModalStack } from "@ellmgate-ai/ui/providers/modal-stack"
import { useLocale } from "@/context/locale/locale"
import { AudiencePicker } from "./audience-picker"
import { PreviewSummary } from "./preview-summary"
import { useSessionExportClient } from "./use-session-export-client"
import type { SessionExportFailure } from "./client"
import type { SessionExport } from "@vindcom/platform-core/schemas/session-export"
import type { SessionExportApi } from "@vindcom/platform-core/schemas/session-export-api"
import {
  availablePurposes,
  buildExportRequest,
  canRequestPreview,
  failureMessageKey,
  initialDraft,
  isAudienceLocked,
  previewExpired,
  setPurpose,
  setTtlDays,
  type ShareDraft,
  type ShareStep,
} from "./share-state"

type ShareState = {
  step: ShareStep
  draft: ShareDraft | undefined
  preview: SessionExportApi.Preview | undefined
  result: SessionExportApi.Receipt | undefined
  busy: boolean
  failure: SessionExportFailure | undefined
}

const INITIAL_STATE: ShareState = {
  step: "configure",
  draft: undefined,
  preview: undefined,
  result: undefined,
  busy: false,
  failure: undefined,
}

function Step(props: ParentProps) {
  return <section class="flex flex-col gap-4">{props.children}</section>
}

function Field(props: ParentProps<{ label: string; gap?: "tight" }>) {
  return (
    <section class="flex flex-col" classList={{ "gap-2": !props.gap, "gap-0.5": props.gap === "tight" }}>
      <span class="type-label-sm text-muted-foreground">{props.label}</span>
      {props.children}
    </section>
  )
}

function Actions(props: ParentProps) {
  return <footer class="flex justify-end gap-2">{props.children}</footer>
}

function Hint(props: ParentProps) {
  return <span class="type-body-sm text-muted-foreground">{props.children}</span>
}

export function DialogShareSession(props: { sessionId: string; directory: string }) {
  const { t } = useLocale()
  const client = useSessionExportClient(() => props.directory)
  const [state, setState] = createStore<ShareState>({ ...INITIAL_STATE })
  const dialog = useModalStack()

  const [policy] = createResource(async () => {
    const result = await client().policy()
    if (!result.ok || !result.data.available || !result.data.policy.enabled) return null
    setState("draft", initialDraft(result.data.policy))
    return result.data.policy
  })

  const purposeLabel = (purpose: SessionExport.Purpose) => t(`sharing.purpose.${purpose}`)

  function updateDraft(next: ShareDraft) {
    setState({ draft: next, failure: undefined })
  }

  async function requestPreview(current: SessionExport.Policy) {
    const draft = state.draft
    if (!draft || state.busy || !canRequestPreview(draft, current)) return
    setState({ busy: true, failure: undefined })
    const result = await client().preview(props.sessionId)
    if (!result.ok) {
      setState({ busy: false, failure: result })
      return
    }
    setState({ busy: false, preview: result.data, step: "preview" })
  }

  async function confirmShare(current: SessionExport.Policy) {
    const draft = state.draft
    const preview = state.preview
    if (!draft || !preview || state.busy) return
    if (previewExpired(preview, Date.now())) {
      setState({ step: "configure", preview: undefined, failure: { ok: false, status: 410, code: "preview_expired" } })
      return
    }
    setState({ busy: true, failure: undefined })
    const result = await client().create(props.sessionId, buildExportRequest(preview.previewId, draft, current))
    if (!result.ok) {
      const expired = result.code === "preview_expired"
      setState({
        busy: false,
        failure: result,
        step: expired ? "configure" : "preview",
        preview: expired ? undefined : preview,
      })
      return
    }
    setState({ busy: false, result: result.data, step: "done" })
  }

  return (
    <Dialog title={t("sharing.share.title")} description={t("sharing.share.description")}>
      <div class="flex flex-col gap-4 p-6 pt-2 w-full sm:min-w-[480px]">
        <Show when={!policy.loading} fallback={<Hint>{t("sharing.share.loading")}</Hint>}>
          <Show
            when={policy()}
            fallback={<span class="type-body-sm text-foreground">{t("sharing.share.unavailable")}</span>}
          >
            {(current) => (
              <Show when={state.draft}>
                {(draft) => (
                  <Switch>
                    <Match when={state.step === "configure"}>
                      <Step>
                        <Field label={t("sharing.purpose.label")}>
                          <Segmented
                            options={availablePurposes(current())}
                            selected={draft().purpose}
                            textOf={purposeLabel}
                            onChoose={(value) => value && updateDraft(setPurpose(draft(), value, current()))}
                          />
                          <Show when={draft().purpose !== "colleague"}>
                            <Hint>
                              {draft().purpose === "support"
                                ? t("sharing.purpose.support.hint")
                                : t("sharing.purpose.archive.hint")}
                            </Hint>
                          </Show>
                        </Field>
                        <Show when={!isAudienceLocked(draft().purpose)}>
                          <AudiencePicker client={client} policy={current()} draft={draft()} onChange={updateDraft} />
                        </Show>
                        <TextField
                          type="number"
                          label={t("sharing.expiry.label")}
                          description={t("sharing.expiry.hint", { max: current().maxTtlDays })}
                          min={1}
                          max={current().maxTtlDays}
                          value={String(draft().ttlDays)}
                          onChange={(value) => updateDraft(setTtlDays(draft(), Number(value), current()))}
                        />
                        <Show when={draft().purpose === "colleague" && !canRequestPreview(draft(), current())}>
                          <Hint>{t("sharing.audience.required")}</Hint>
                        </Show>
                        <FailureMessage failure={state.failure} />
                        <Actions>
                          <Button look="quiet" type="button" onClick={() => dialog.dismiss()}>
                            {t("shared.btn.cancel")}
                          </Button>
                          <Button
                            look="filled"
                            type="button"
                            disabled={state.busy || !canRequestPreview(draft(), current())}
                            onClick={() => void requestPreview(current())}
                          >
                            {state.busy ? t("sharing.preview.loading") : t("sharing.preview.action")}
                          </Button>
                        </Actions>
                      </Step>
                    </Match>
                    <Match when={state.step === "preview" && state.preview}>
                      {(preview) => (
                        <Step>
                          <span class="type-label text-foreground">{t("sharing.preview.title")}</span>
                          <PreviewSummary preview={preview()} />
                          <FailureMessage failure={state.failure} />
                          <Actions>
                            <Button
                              look="quiet"
                              type="button"
                              disabled={state.busy}
                              onClick={() => setState({ step: "configure", failure: undefined })}
                            >
                              {t("sharing.preview.back")}
                            </Button>
                            <Button
                              look="filled"
                              type="button"
                              disabled={state.busy}
                              onClick={() => void confirmShare(current())}
                            >
                              {state.busy ? t("sharing.share.sharing") : t("sharing.share.confirm")}
                            </Button>
                          </Actions>
                        </Step>
                      )}
                    </Match>
                    <Match when={state.step === "done" && state.result}>
                      {(result) => (
                        <Step>
                          <span class="type-label text-foreground">{t("sharing.result.title")}</span>
                          <TextField label={t("sharing.result.id")} value={result().id} readOnly copyable />
                          <Field label={t("sharing.result.expires")} gap="tight">
                            <span class="type-body-sm text-foreground">
                              {new Date(result().expiresAt).toLocaleString()}
                            </span>
                          </Field>
                          <Show when={result().injectionSuspected}>
                            <Hint>{t("sharing.result.injection")}</Hint>
                          </Show>
                          <Actions>
                            <Button look="filled" type="button" onClick={() => dialog.dismiss()}>
                              {t("sharing.result.done")}
                            </Button>
                          </Actions>
                        </Step>
                      )}
                    </Match>
                  </Switch>
                )}
              </Show>
            )}
          </Show>
        </Show>
      </div>
    </Dialog>
  )
}

export function FailureMessage(props: { failure: SessionExportFailure | undefined }) {
  const i18n = useLocale()
  return (
    <Show when={props.failure}>
      {(failure) => (
        <span role="alert" class="type-body-sm text-destructive">
          {i18n.t(failureMessageKey(failure()))}
        </span>
      )}
    </Show>
  )
}
