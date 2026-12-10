import { z } from "zod"
import { AgentUpdateStatus, agentUpdateStatusView, type AgentUpdateBadgeVariant } from "#lib/agent-update-status.ts"

const Count = z.number().int().nonnegative()
const Instant = z.string().datetime()
const Version = z.string().min(1).max(64)

export const GatewayStatus = AgentUpdateStatus.extract(["console_update_required", "update_available", "up_to_date", "unknown"])
export type GatewayStatus = z.infer<typeof GatewayStatus>

export const FleetCompatibility = z.strictObject({
  adminConsole: z.strictObject({
    version: Version,
    comparable: z.boolean(),
    consoleContract: Count,
    engineContract: Count,
  }),
  gateways: z.array(
    z.strictObject({
      instanceId: z.string().min(1).max(128),
      version: Version,
      status: GatewayStatus,
      lastSeenAt: Instant,
    }),
  ),
  clients: z.strictObject({
    update_required: Count,
    console_update_required: Count,
    update_available: Count,
    up_to_date: Count,
    unknown: Count,
    total: Count,
  }),
  signals: z.array(
    z.strictObject({
      source: z.enum(["audit_batch", "config_request"]),
      reason: z.string().min(1).max(64),
      agentType: z.string().max(64).nullable(),
      clientVersion: Version.nullable(),
      seenCount: Count,
      lastSeenAt: Instant,
    }),
  ),
})
export type FleetCompatibility = z.infer<typeof FleetCompatibility>

export const FleetCompatibilityBody = z.strictObject({ data: FleetCompatibility })

export function readFleetCompatibility(body: unknown): FleetCompatibility | null {
  const parsed = FleetCompatibilityBody.safeParse(body)
  return parsed.success ? parsed.data.data : null
}

const GATEWAY_LABELS: Readonly<Record<GatewayStatus, string>> = {
  console_update_required: "Console update required",
  update_available: "Update available",
  up_to_date: "Up to date",
  unknown: "Unknown",
}

export function gatewayStatusView(status: GatewayStatus): { label: string; variant: AgentUpdateBadgeVariant } {
  return { label: GATEWAY_LABELS[status], variant: agentUpdateStatusView(status).variant }
}

export function consoleUpdateNeeded(compatibility: FleetCompatibility): boolean {
  return (
    compatibility.clients.console_update_required > 0 ||
    compatibility.signals.length > 0 ||
    compatibility.gateways.some((gateway) => gateway.status === "console_update_required")
  )
}

export type FleetNoticeTarget =
  | { readonly kind: "clients"; readonly filter: "update_required" | "console_update_required" }
  | { readonly kind: "versions" }

export interface FleetNoticeFinding {
  readonly key: string
  readonly text: string
  readonly action: string
  readonly target: FleetNoticeTarget
}

export interface FleetNotice {
  readonly headline: string
  readonly findings: readonly FleetNoticeFinding[]
}

function plural(count: number, one: string, many: string): string {
  return count === 1 ? `1 ${one}` : `${count} ${many}`
}

function gatewaysWith(compatibility: FleetCompatibility, status: GatewayStatus): number {
  return compatibility.gateways.filter((gateway) => gateway.status === status).length
}

const VERSIONS: FleetNoticeTarget = { kind: "versions" }

export function fleetNotice(compatibility: FleetCompatibility): FleetNotice | null {
  const { clients } = compatibility
  const newerGateways = gatewaysWith(compatibility, "console_update_required")
  const olderGateways = gatewaysWith(compatibility, "update_available")
  const candidates: ReadonlyArray<FleetNoticeFinding | null> = [
    clients.update_required > 0
      ? {
          key: "clients-update-required",
          text: `${plural(clients.update_required, "client", "clients")} will not run until updated`,
          action: "View clients",
          target: { kind: "clients", filter: "update_required" },
        }
      : null,
    clients.console_update_required > 0
      ? {
          key: "clients-newer",
          text: `${plural(clients.console_update_required, "client is", "clients are")} newer than this console`,
          action: "View clients",
          target: { kind: "clients", filter: "console_update_required" },
        }
      : null,
    newerGateways > 0
      ? {
          key: "gateways-newer",
          text: `${plural(newerGateways, "gateway is", "gateways are")} newer than this console`,
          action: "View versions",
          target: VERSIONS,
        }
      : null,
    olderGateways > 0
      ? {
          key: "gateways-older",
          text: `${plural(olderGateways, "gateway is", "gateways are")} older than this console`,
          action: "View versions",
          target: VERSIONS,
        }
      : null,
    compatibility.signals.length > 0
      ? {
          key: "unrecognised-reports",
          text: "Devices sent reports this console does not recognise",
          action: "View reports",
          target: VERSIONS,
        }
      : null,
  ]
  const findings = candidates.filter((finding): finding is FleetNoticeFinding => finding !== null)
  if (findings.length === 0) return null
  const headline = consoleUpdateNeeded(compatibility) ? "Console update required" : "Updates needed"
  return { headline, findings }
}

export function fleetNoticeFingerprint(compatibility: FleetCompatibility): string {
  const { clients } = compatibility
  return [
    clients.update_required,
    clients.console_update_required,
    gatewaysWith(compatibility, "console_update_required"),
    gatewaysWith(compatibility, "update_available"),
    compatibility.signals.length,
  ].join(".")
}

export function noticeHref(target: FleetNoticeTarget): string {
  return target.kind === "clients" ? `/agents?update=${target.filter}` : "/agents#deployment-versions"
}
