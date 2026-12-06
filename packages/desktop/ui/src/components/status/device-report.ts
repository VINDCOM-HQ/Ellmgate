import { createResource, onCleanup, type Accessor } from "solid-js"
import {
  shadowAiReportView,
  type DeviceReportSource,
  type ShadowAiReportView,
  type ShadowAiSource,
} from "@ellmgate-ai/sdk/device-report-view"
import { useEngineClient } from "@/context/engine/engine-client"

const REFRESH_MS = 60_000

export const DEVICE_REPORT_SOURCE_KEYS = {
  installed_app: "deviceReport.source.installedApp",
  cli_tool: "deviceReport.source.cliTool",
  local_model_server: "deviceReport.source.localModelServer",
  ide_extension: "deviceReport.source.ideExtension",
  browser_extension: "deviceReport.source.browserExtension",
  model_file: "deviceReport.source.modelFile",
  sdk_package: "deviceReport.source.sdkPackage",
} as const satisfies Record<ShadowAiSource, string>

export const DEVICE_REPORT_STATUS_KEYS = {
  sent: "deviceReport.status.sent",
  pending: "deviceReport.status.pending",
  refused: "deviceReport.status.refused",
} as const satisfies Record<ShadowAiReportView["status"], string>

export type DeviceReportKey =
  | (typeof DEVICE_REPORT_SOURCE_KEYS)[ShadowAiSource]
  | (typeof DEVICE_REPORT_STATUS_KEYS)[ShadowAiReportView["status"]]
  | "deviceReport.intro"
  | "deviceReport.scanned"
  | "deviceReport.truncated"
  | "deviceReport.foundIn"
  | "deviceReport.nothingFound"
  | "deviceReport.serves"

export type DeviceReportTranslate = (key: DeviceReportKey, params?: Record<string, string>) => string

export function deviceReportSourceLabel(source: DeviceReportSource, t: DeviceReportTranslate): string {
  return source.kind === "known" ? t(DEVICE_REPORT_SOURCE_KEYS[source.source]) : source.text
}

export function deviceReportStatusText(
  view: ShadowAiReportView,
  t: DeviceReportTranslate,
  formatTime: (millis: number) => string,
): string {
  const key = DEVICE_REPORT_STATUS_KEYS[view.status]
  return view.sentAt === undefined ? t(key) : t(key, { time: formatTime(view.sentAt) })
}

export function useDeviceReport(): Accessor<ShadowAiReportView | undefined> {
  const engine = useEngineClient()
  const [report, { refetch }] = createResource(async () => {
    try {
      const answer = await engine.client.listDeviceReports()
      return shadowAiReportView(answer.data?.data)
    } catch {
      return undefined
    }
  })
  const timer = setInterval(() => void refetch(), REFRESH_MS)
  onCleanup(() => clearInterval(timer))
  return () => report.latest
}
