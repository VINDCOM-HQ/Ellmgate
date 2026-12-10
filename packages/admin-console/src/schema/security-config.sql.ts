import { pgTable, uuid, boolean, timestamp, jsonb, varchar, integer, text } from "drizzle-orm/pg-core"
import { tenantTable } from "./tenant.sql"

export const securityConfigTable = pgTable("security_config", {
  id: uuid("id").defaultRandom().primaryKey(),
  tenantId: uuid("tenant_id")
    .notNull()
    .references(() => tenantTable.id, { onDelete: "cascade" })
    .unique(),
  enabled: boolean("enabled").notNull().default(true),
  secretScanning: jsonb("secret_scanning")
    .$type<{ enabled: boolean; action: "redact" | "block" | "audit" }>()
    .notNull()
    .default({ enabled: true, action: "redact" }),
  injectionDetection: jsonb("injection_detection")
    .$type<{ enabled: boolean; action: "warn" | "block" | "audit"; sensitivity: "low" | "medium" | "high" }>()
    .notNull()
    .default({ enabled: true, action: "warn", sensitivity: "medium" }),
  canaryTokens: jsonb("canary_tokens")
    .$type<{ enabled: boolean; action?: "alert" | "block" }>()
    .notNull()
    .default({ enabled: false }),
  allowlist: jsonb("allowlist").$type<string[]>().notNull().default([]),
  customPatterns: jsonb("custom_patterns")
    .$type<
      Array<{
        id: string
        name: string
        regex: string
        severity: "low" | "medium" | "high" | "critical"
        action: "audit" | "redact" | "block"
      }>
    >()
    .notNull()
    .default([]),
  termMasking: jsonb("term_masking")
    .$type<{
      enabled: boolean
      terms: Array<{ id: string; term: string; replacement: string; caseSensitive: boolean }>
    }>()
    .notNull()
    .default({ enabled: false, terms: [] }),
  pciProtection: jsonb("pci_protection")
    .$type<{ enabled: boolean; action: "redact" | "block" | "audit"; validateLuhn: boolean }>()
    .notNull()
    .default({ enabled: false, action: "redact", validateLuhn: true }),
  piiProtection: jsonb("pii_protection")
    .$type<{ enabled: boolean; action: "redact" | "block" | "audit" }>()
    .notNull()
    .default({ enabled: false, action: "redact" }),
  shadowAiDiscovery: jsonb("shadow_ai_discovery")
    .$type<{
      enabled: boolean
      scanIntervalMinutes: number
      sources?: Partial<Record<string, boolean>>
      sdkPackagePaths?: string[]
      workEmailDomains?: string[]
    }>()
    .notNull()
    .default({ enabled: false, scanIntervalMinutes: 30 }),
  storeTraceSpans: boolean("store_trace_spans").notNull().default(true),
  allowOpenTelemetryExport: boolean("allow_open_telemetry_export").notNull().default(false),
  allowOperationalLogExport: boolean("allow_operational_log_export").notNull().default(false),
  allowObservabilityContentAccess: boolean("allow_observability_content_access").notNull().default(false),
  siemExportEnabled: boolean("siem_export_enabled").notNull().default(false),
  siemExportWebhookUrl: varchar("siem_export_webhook_url", { length: 2048 }),
  siemExportIntervalMinutes: integer("siem_export_interval_minutes").notNull().default(60),
  siemExportSigningSecretEnc: text("siem_export_signing_secret_enc"),
  siemExportSigningSecretRotatedAt: timestamp("siem_export_signing_secret_rotated_at", { withTimezone: true }),
  redactToolOutputSecrets: boolean("redact_tool_output_secrets").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
})
