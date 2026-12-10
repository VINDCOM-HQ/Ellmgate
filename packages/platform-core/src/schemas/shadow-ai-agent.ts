import z from "zod"
import { ShadowAi } from "./shadow-ai"
import { ShadowAiCatalogue } from "./shadow-ai-catalogue"
import { ShadowAiSettings } from "./shadow-ai-settings"
import { UserKeyProtocol } from "../enrollment/user-key-protocol"

export namespace ShadowAiAgent {
  export const MAX_HEARTBEAT_BYTES = 4096
  export const HEARTBEAT_SCHEMA_VERSION = 1
  export const STALE_AFTER_MINUTES = 30
  export const POLICY_SCHEMA_VERSION = 1
  export const POLICY_VERSION_LABEL = "agent-policy-v1"
  export const HEARTBEAT_SECONDS = 300
  export const INVENTORY_SCHEMA_VERSION = 1
  export const MAX_INVENTORY_BYTES = 4 * 1024 * 1024
  export const MAX_ACCOUNTS = 64
  export const MAX_UNLINKED_LISTED = 200
  export const MAX_GATEWAY_URL_LENGTH = 2048

  export const AgentVersion = z.string().regex(/^\d{1,4}\.\d{1,4}\.\d{1,4}(-[0-9A-Za-z.-]{1,32})?$/)
  export const PolicyVersion = z.string().regex(/^[a-f0-9]{64}$/)

  export const Signal = z.enum([
    "service_restarted",
    "policy_unverified",
    "policy_expired",
    "catalogue_unreadable",
    "scan_failed",
    "scan_truncated",
    "clock_skew",
  ])
  export type Signal = z.infer<typeof Signal>

  export const Heartbeat = z.strictObject({
    schemaVersion: z.literal(HEARTBEAT_SCHEMA_VERSION),
    agentVersion: AgentVersion,
    platform: ShadowAi.Platform,
    policyVersion: PolicyVersion.nullable(),
    catalogueVersion: ShadowAiCatalogue.Version.nullable(),
    lastInventoryAt: z.string().datetime().nullable(),
    signals: z.array(Signal).max(Signal.options.length),
  })
  export type Heartbeat = z.infer<typeof Heartbeat>

  export const HeartbeatReply = z.strictObject({
    data: z.strictObject({ accepted: z.literal(true), policyVersion: PolicyVersion.nullable() }),
  })
  export type HeartbeatReply = z.infer<typeof HeartbeatReply>

  export const Policy = z.strictObject({
    schemaVersion: z.literal(POLICY_SCHEMA_VERSION),
    heartbeatSeconds: z.literal(HEARTBEAT_SECONDS),
    discovery: ShadowAiSettings.Delivered,
    catalogue: ShadowAiCatalogue.Catalogue,
    gatewayUrl: z.string().url().max(MAX_GATEWAY_URL_LENGTH).nullable(),
  })
  export type Policy = z.infer<typeof Policy>

  export const Account = z.strictObject({
    osAccount: UserKeyProtocol.OsAccount,
    truncated: z.boolean(),
    findings: z.array(ShadowAi.Finding).max(ShadowAi.MAX_FINDINGS),
  })
  export type Account = z.infer<typeof Account>

  export const Inventory = z
    .strictObject({
      schemaVersion: z.literal(INVENTORY_SCHEMA_VERSION),
      catalogueVersion: ShadowAiCatalogue.Version,
      platform: ShadowAi.Platform,
      scannedAt: z.string().datetime(),
      sources: z.array(ShadowAi.Source).max(ShadowAi.Source.options.length),
      accounts: z.array(Account).max(MAX_ACCOUNTS),
    })
    .superRefine((inventory, context) => {
      const seen = new Set<string>()
      for (const [index, account] of inventory.accounts.entries()) {
        if (seen.has(account.osAccount))
          context.addIssue({
            code: "custom",
            path: ["accounts", index, "osAccount"],
            message: "Each OS account appears once",
          })
        seen.add(account.osAccount)
      }
    })
  export type Inventory = z.infer<typeof Inventory>

  export function accountReport(inventory: Inventory, account: Account, hostname: string): ShadowAi.Report {
    return {
      schemaVersion: ShadowAi.REPORT_SCHEMA_VERSION,
      catalogueVersion: inventory.catalogueVersion,
      inventory: "full",
      hostname,
      platform: inventory.platform,
      scannedAt: inventory.scannedAt,
      sources: inventory.sources,
      truncated: account.truncated,
      findings: account.findings,
    }
  }

  export const UnlinkedComponent = z.strictObject({
    componentId: ShadowAi.ComponentId,
    catalogueId: ShadowAiCatalogue.Id,
    name: z.string().max(128),
    source: ShadowAi.Source,
    accounts: z.number().int().min(1),
  })
  export type UnlinkedComponent = z.infer<typeof UnlinkedComponent>

  export const Health = z.enum(["healthy", "warning", "stale"])
  export type Health = z.infer<typeof Health>

  export const Status = z.strictObject({
    deviceId: z.string().uuid(),
    hostname: z.string().max(255),
    platform: z.string().max(16),
    agentVersion: AgentVersion,
    policyVersion: PolicyVersion.nullable(),
    policyCurrent: z.boolean(),
    catalogueVersion: ShadowAiCatalogue.Version.nullable(),
    lastHeartbeatAt: z.string().datetime(),
    lastInventoryAt: z.string().datetime().nullable(),
    signals: z.array(Signal),
    health: Health,
    unlinkedAccounts: z.number().int().min(0),
    unlinkedComponents: z.array(UnlinkedComponent).max(MAX_UNLINKED_LISTED),
  })
  export type Status = z.infer<typeof Status>

  export function healthOf(lastHeartbeatAt: string, signals: readonly Signal[], now: number): Health {
    const seen = Date.parse(lastHeartbeatAt)
    if (!Number.isFinite(seen) || now - seen > STALE_AFTER_MINUTES * 60_000) return "stale"
    return signals.length > 0 ? "warning" : "healthy"
  }
}
