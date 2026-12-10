import type { DeviceReportSource, ShadowAiReportView, ShadowAiSource } from "@ellmgate-ai/sdk/device-report-view"

const SOURCE_LABELS: Readonly<Record<ShadowAiSource, string>> = {
  installed_app: "Installed apps",
  cli_tool: "Command line tools",
  local_model_server: "Local model servers",
  ide_extension: "IDE extensions",
  browser_extension: "Browser extensions",
  model_file: "Model files",
  sdk_package: "SDK packages",
  ai_agent: "AI agents",
  mcp_server: "MCP servers",
  agent_plugin: "Agent plugins",
  api_key: "AI API keys",
}

const STATUS_TEXT: Readonly<Record<ShadowAiReportView["status"], string>> = {
  sent: "Sent to your Admin Console",
  pending: "Waiting to be sent to your Admin Console",
  refused: "Your Admin Console did not accept this report",
}

const STATUS_TONE: Readonly<Record<ShadowAiReportView["status"], string>> = {
  sent: "info",
  pending: "info",
  refused: "warning",
}

export const DEVICE_REPORT_TITLE = "Shadow AI discovery"
export const DEVICE_REPORT_INTRO =
  "What Shadow AI discovery reported to your organisation about AI tools on this device."

export type FormatTime = (millis: number) => string

export function formatReportTime(millis: number): string {
  return new Date(millis).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })
}

export function deviceSourceLabel(source: DeviceReportSource): string {
  return source.kind === "known" ? SOURCE_LABELS[source.source] : source.text
}

export function deviceReportStatus(view: ShadowAiReportView, formatTime: FormatTime): string {
  const status = STATUS_TEXT[view.status]
  return view.sentAt === undefined ? status : `${status} ${formatTime(view.sentAt)}`
}

export function DeviceReportPanel(props: { view: ShadowAiReportView; formatTime?: FormatTime }) {
  const { view } = props
  const formatTime = props.formatTime ?? formatReportTime
  return (
    <details class="eg-device-report" data-slot="device-report" data-tone={STATUS_TONE[view.status]}>
      <summary class="eg-device-report-summary">
        <span class="eg-device-report-title">{DEVICE_REPORT_TITLE}</span>
        <span class="eg-device-report-status" role="status">
          {deviceReportStatus(view, formatTime)}
        </span>
      </summary>
      <div class="eg-device-report-body">
        <p class="eg-device-report-muted">{DEVICE_REPORT_INTRO}</p>
        <p
          class="eg-device-report-muted"
          data-slot="device-report-scanned"
        >{`Scanned ${formatTime(view.scannedAt)}`}</p>
        {view.truncated ? (
          <p class="eg-device-report-muted" data-slot="device-report-truncated">
            Shortened to fit the report size limit
          </p>
        ) : null}
        <p class="eg-device-report-muted">Found in</p>
        {view.sources.length === 0 ? (
          <p class="eg-device-report-name">No AI tools found</p>
        ) : (
          <ul class="eg-device-report-sources" data-slot="device-report-sources">
            {view.sources.map((source) => (
              <li key={deviceSourceLabel(source)} class="eg-device-report-chip">
                {deviceSourceLabel(source)}
              </li>
            ))}
          </ul>
        )}
        <ul class="eg-device-report-products" data-slot="device-report-products">
          {view.products.map((product, index) => (
            <li key={`${index}:${product.name}`} class="eg-device-report-product">
              <span class="eg-device-report-name">{product.name}</span>
              <span class="eg-device-report-source">{deviceSourceLabel(product.source)}</span>
              {product.serves.length > 0 ? (
                <span class="eg-device-report-serves">{`Serves ${product.serves.join(", ")}`}</span>
              ) : null}
            </li>
          ))}
        </ul>
      </div>
    </details>
  )
}
