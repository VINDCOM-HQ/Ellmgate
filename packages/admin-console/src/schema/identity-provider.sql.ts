import { pgTable, uuid, varchar, text, jsonb, boolean, timestamp } from "drizzle-orm/pg-core"

export const identityProviderTable = pgTable("identity_provider", {
  id: uuid("id").defaultRandom().primaryKey(),
  singleton: boolean("singleton").notNull().default(true).unique(),
  provider: varchar("provider", { length: 32 }).notNull(),
  adminClientId: text("admin_client_id").notNull(),
  adminClientSecretEnc: text("admin_client_secret_enc"),
  agentClientIds: jsonb("agent_client_ids").$type<string[]>().notNull().default([]),
  webuiClientId: text("webui_client_id"),
  webuiClientSecretEnc: text("webui_client_secret_enc"),
  additionalAudiences: jsonb("additional_audiences").$type<string[]>().notNull().default([]),
  tenantDirectoryId: text("tenant_directory_id"),
  domain: text("domain"),
  discoveryUrl: text("discovery_url"),
  scopes: text("scopes"),
  claimUserId: text("claim_user_id"),
  claimEmail: text("claim_email"),
  claimGroups: text("claim_groups"),
  enabled: boolean("enabled").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
})
