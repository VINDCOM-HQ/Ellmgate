import { For, Show } from "solid-js"
import { useLocale } from "@/context/locale/locale"
import type { SessionExportApi } from "@vindcom/platform-core/schemas/session-export-api"
import { formatBytes, redactionRows } from "./share-state"

export function PreviewSummary(props: { preview: SessionExportApi.Preview }) {
  const i18n = useLocale()
  const rows = () => redactionRows(props.preview)

  return (
    <div class="flex flex-col gap-4">
      <span class="type-label text-foreground truncate">{props.preview.title}</span>
      <dl class="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Stat label={i18n.t("sharing.preview.messages")} value={String(props.preview.stats.messages)} />
        <Stat label={i18n.t("sharing.preview.toolCalls")} value={String(props.preview.stats.toolCalls)} />
        <Stat label={i18n.t("sharing.preview.diffs")} value={String(props.preview.stats.diffs)} />
        <Stat label={i18n.t("sharing.preview.size")} value={formatBytes(props.preview.bytes)} />
      </dl>
      <div class="flex flex-col gap-1.5">
        <span class="type-label-sm text-muted-foreground">{i18n.t("sharing.preview.redactions")}</span>
        <Show
          when={props.preview.redaction.total > 0}
          fallback={<span class="type-body-sm text-foreground">{i18n.t("sharing.preview.redactionsNone")}</span>}
        >
          <span class="type-label-sm text-foreground">
            {i18n.t("sharing.preview.redactionsTotal", { total: props.preview.redaction.total })}
          </span>
          <ul class="flex flex-col gap-0.5">
            <For each={rows()}>
              {(row) => (
                <li class="flex justify-between type-body-sm text-foreground">
                  <span>{row.kind}</span>
                  <span>{row.count}</span>
                </li>
              )}
            </For>
          </ul>
        </Show>
      </div>
      <ul class="flex flex-col gap-1 type-body-sm text-foreground">
        <li>
          {props.preview.includesReasoning
            ? i18n.t("sharing.preview.reasoningIncluded")
            : i18n.t("sharing.preview.reasoningExcluded")}
        </li>
        <li>
          {props.preview.toolOutput === "none"
            ? i18n.t("sharing.preview.toolOutputNone")
            : i18n.t("sharing.preview.toolOutputTruncated", { count: props.preview.truncatedToolOutputs })}
        </li>
        <Show when={props.preview.omittedAttachments > 0}>
          <li>{i18n.t("sharing.preview.attachmentsOmitted", { count: props.preview.omittedAttachments })}</li>
        </Show>
      </ul>
    </div>
  )
}

function Stat(props: { label: string; value: string }) {
  return (
    <div class="flex flex-col gap-0.5 rounded-md border border-border bg-raised px-3 py-2">
      <dt class="type-body-sm text-muted-foreground">{props.label}</dt>
      <dd class="type-label text-foreground">{props.value}</dd>
    </div>
  )
}
