import {
  bigint,
  pgEnum,
  pgTable,
  uuid,
  varchar,
  integer,
  boolean,
  timestamp,
  text,
  jsonb,
  uniqueIndex,
} from "drizzle-orm/pg-core"
import { sql } from "drizzle-orm"
import type { EnrollmentUserKeyAdmin } from "@vindcom/platform-core/schemas/enrollment-user-key-admin"
import type { ImprovementTargeting } from "@vindcom/platform-core/schemas/improvement-targeting"

export const licenseTierEnum = pgEnum("license_tier", ["community", "enterprise"])
export const licenseStatusEnum = pgEnum("license_status", ["active", "expired", "grace_period", "suspended"])

export const tenantTable = pgTable(
  "tenant",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    name: varchar("name", { length: 255 }).notNull(),
    slug: varchar("slug", { length: 128 }).notNull().unique(),
    entraDirectoryId: uuid("entra_directory_id").notNull(),
    idpType: varchar("idp_type", { length: 32 }).notNull().default("entra"),
    idpDirectoryId: text("idp_directory_id").notNull(),
    enabled: boolean("enabled").notNull().default(true),
    isDeploymentTenant: boolean("is_deployment_tenant").notNull().default(false),
    configTtlHours: integer("config_ttl_hours").notNull().default(72),
    auditSigningKeyEnc: text("audit_signing_key_enc").notNull(),
    consoleIdleTimeoutMinutes: integer("console_idle_timeout_minutes").notNull().default(30),
    consoleAbsoluteTimeoutHours: integer("console_absolute_timeout_hours").notNull().default(8),
    agentIdleTimeoutMinutes: integer("agent_idle_timeout_minutes").notNull().default(60),
    agentAbsoluteTimeoutHours: integer("agent_absolute_timeout_hours").notNull().default(24),
    pciMode: boolean("pci_mode").notNull().default(false),
    agentSessionAssuranceIssuers: jsonb("agent_session_assurance_issuers").notNull().default({}),
    agentSessionAssurancePinned: boolean("agent_session_assurance_pinned").notNull().default(false),
    agentSessionAssurancePinnedIssuer: text("agent_session_assurance_pinned_issuer"),
    requireEnrolledDeviceMode: varchar("require_enrolled_device_mode", { length: 16 })
      .$type<EnrollmentUserKeyAdmin.EnrolledDeviceMode>()
      .notNull()
      .default("off"),
    userKeyCapDefault: integer("user_key_cap_default").notNull().default(25),
    userKeyDormantDays: integer("user_key_dormant_days").notNull().default(90),
    attestationMaxAgeHours: integer("attestation_max_age_hours").notNull().default(24),
    botHostPlatforms: jsonb("bot_host_platforms")
      .$type<{ teams: boolean; slack: boolean; discord: boolean }>()
      .notNull()
      .default({ teams: true, slack: true, discord: false }),
    defaultPersonaName: varchar("default_persona_name", { length: 128 }),
    consoleAssistantPersonaName: varchar("console_assistant_persona_name", { length: 128 }),
    disabledNativeAgents: jsonb("disabled_native_agents").$type<string[]>().notNull().default([]),
    defaultAgents: jsonb("default_agents")
      .$type<{ desktop?: string; tui?: string; vscode?: string; webui?: string; bots?: string }>()
      .notNull()
      .default({}),
    improvementPolicy: jsonb("improvement_policy").$type<ImprovementTargeting.Stored>(),
    policyRevision: bigint("policy_revision", { mode: "number" }).notNull().default(0),

    licenseKeyEnc: text("license_key_enc"),
    licenseTier: licenseTierEnum("license_tier").default("community"),
    licenseMaxSeats: integer("license_max_seats").default(5),
    licenseStatus: licenseStatusEnum("license_status").default("active"),
    licenseFeatures: jsonb("license_features").$type<Record<string, unknown>>(),
    licenseExpiresAt: timestamp("license_expires_at", { withTimezone: true }),
    lastLicenseCheckAt: timestamp("last_license_check_at", { withTimezone: true }),
    gracePeriodUntil: timestamp("grace_period_until", { withTimezone: true }),
    tenantApiKeyEnc: text("tenant_api_key_enc"),
    activationRegistrationTokenEnc: text("activation_registration_token_enc"),
    licenseActivationContext: jsonb("license_activation_context").$type<Record<string, unknown>>(),

    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    uniqueIndex("tenant_deployment_singleton_idx")
      .on(table.isDeploymentTenant)
      .where(sql`${table.isDeploymentTenant}`),
  ],
)
