import { For, Show } from "solid-js"
import { Icon, type IconProps } from "@ellmgate-ai/ui/display/icon"
import { Chip } from "@ellmgate-ai/ui/feedback/chip"
import type { ShadowAiReportView } from "@ellmgate-ai/sdk/device-report-view"
import { deviceReportSourceLabel, deviceReportStatusText, type DeviceReportTranslate } from "./device-report"

const STATUS_ICON = {
  sent: { name: "circle-check", tone: "text-success" },
  pending: { name: "circle-info", tone: "text-subtle-foreground" },
  refused: { name: "circle-alert", tone: "text-warning" },
} as const satisfies Record<ShadowAiReportView["status"], { name: IconProps["name"]; tone: string }>

export function DeviceReportPanel(props: {
  view: ShadowAiReportView
  t: DeviceReportTranslate
  formatTime: (millis: number) => string
}) {
  const icon = () => STATUS_ICON[props.view.status]
  return (
    <div data-slot="device-report" class="flex flex-col gap-2 px-1 py-1">
      <p class="type-body-sm text-muted-foreground">{props.t("deviceReport.intro")}</p>
      <div data-slot="device-report-status" role="status" class="flex items-center gap-2">
        <Icon name={icon().name} size="sm" class={`shrink-0 ${icon().tone}`} />
        <span class="type-body text-foreground">{deviceReportStatusText(props.view, props.t, props.formatTime)}</span>
      </div>
      <span data-slot="device-report-scanned" class="type-body-sm text-muted-foreground">
        {props.t("deviceReport.scanned", { time: props.formatTime(props.view.scannedAt) })}
      </span>
      <Show when={props.view.truncated}>
        <span data-slot="device-report-truncated" class="type-body-sm text-muted-foreground">
          {props.t("deviceReport.truncated")}
        </span>
      </Show>
      <div class="flex flex-col gap-1">
        <span class="type-body-sm text-muted-foreground">{props.t("deviceReport.foundIn")}</span>
        <Show
          when={props.view.sources.length > 0}
          fallback={<span class="type-body text-foreground">{props.t("deviceReport.nothingFound")}</span>}
        >
          <div data-slot="device-report-sources" class="flex flex-wrap gap-1">
            <For each={props.view.sources}>{(source) => <Chip>{deviceReportSourceLabel(source, props.t)}</Chip>}</For>
          </div>
        </Show>
      </div>
      <ul data-slot="device-report-products" class="flex flex-col gap-1 max-h-64 overflow-y-auto">
        <For each={props.view.products}>
          {(product) => (
            <li data-slot="device-report-product" class="flex flex-col py-1 pl-1 pr-2 rounded-md">
              <span class="flex items-baseline gap-2">
                <span class="flex-1 min-w-0 truncate type-body text-foreground">{product.name}</span>
                <span class="shrink-0 type-body-sm text-subtle-foreground">
                  {deviceReportSourceLabel(product.source, props.t)}
                </span>
              </span>
              <Show when={product.serves.length > 0}>
                <span class="type-body-sm text-muted-foreground">
                  {props.t("deviceReport.serves", { models: product.serves.join(", ") })}
                </span>
              </Show>
            </li>
          )}
        </For>
      </ul>
    </div>
  )
}
