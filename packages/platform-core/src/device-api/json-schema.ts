import z from "zod"
import { ManagedConfigV2 } from "@vindcom/platform-core/config/managed-config-v2"
import { DeviceAuditBatch } from "./audit-batch"
import { AuditReport } from "./audit-report"
import { DeviceBootstrap } from "./bootstrap"
import { DeviceConfigEvents } from "./config-events"
import { DeviceHeartbeat } from "./heartbeat"

export namespace DeviceApiJsonSchema {
  export const FILE_NAME = "device-api.schema.json"

  const CONTRACTS = {
    HeartbeatRequest: DeviceHeartbeat.Request,
    HeartbeatResponseBody: DeviceHeartbeat.ResponseBody,
    BootstrapRequest: DeviceBootstrap.Request,
    BootstrapTenant: ManagedConfigV2.BootstrapTenant,
    AuditBatchAcceptedBody: DeviceAuditBatch.AcceptedBody,
    AuditReportRequest: AuditReport.Body,
    AuditReportReplyBody: AuditReport.ReplyBody,
    ConfigChangedEvent: DeviceConfigEvents.ConfigChanged,
  } as const

  export function generate(): Record<keyof typeof CONTRACTS, unknown> {
    const entries = Object.entries(CONTRACTS).map(([name, schema]) => [
      name,
      z.toJSONSchema(schema, { target: "draft-2020-12", unrepresentable: "throw" }),
    ])
    return Object.fromEntries(entries)
  }

  export function text(): string {
    return `${JSON.stringify(generate(), null, 2)}\n`
  }
}
