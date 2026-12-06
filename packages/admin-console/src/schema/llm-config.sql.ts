import { pgTable, uuid, varchar, boolean, timestamp, jsonb, text, index } from "drizzle-orm/pg-core"
import { tenantTable } from "./tenant.sql"

export const llmConfigTable = pgTable(
  "llm_config",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenantTable.id, { onDelete: "cascade" }),
    providerId: varchar("provider_id", { length: 128 }).notNull(),
    modelId: varchar("model_id", { length: 255 }).notNull(),
    modelType: varchar("model_type", { length: 32 }).notNull().default("llm"),
    enabled: boolean("enabled").notNull().default(true),
    allowedRoleIds: jsonb("allowed_role_ids").$type<string[]>().notNull().default([]),
    providerConfigEnc: text("provider_config_enc"),
    pricing: jsonb("pricing").$type<Record<string, number> | null>().default(null),
    modelOptions: jsonb("model_options").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    index("llm_config_tenant_idx").on(table.tenantId),
    index("llm_config_provider_idx").on(table.tenantId, table.providerId),
    index("llm_config_model_type_idx").on(table.tenantId, table.modelType),
  ],
)
