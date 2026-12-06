import { pgTable, uuid, boolean, integer, smallint, varchar, timestamp } from "drizzle-orm/pg-core"
import { tenantTable } from "./tenant.sql"

export const memoryConfigTable = pgTable("memory_config", {
  id: uuid("id").defaultRandom().primaryKey(),
  tenantId: uuid("tenant_id")
    .notNull()
    .references(() => tenantTable.id, { onDelete: "cascade" })
    .unique(),
  autoCompaction: boolean("auto_compaction").notNull().default(true),
  outputPruning: boolean("output_pruning").notNull().default(true),
  compactionThresholdPercent: smallint("compaction_threshold_percent"),
  compactionModelProvider: varchar("compaction_model_provider", { length: 128 }),
  compactionModelId: varchar("compaction_model_id", { length: 255 }),
  localSessionRetentionDays: integer("local_session_retention_days"),
  gatewaySessionRetentionDays: integer("gateway_session_retention_days"),
  personalisationEnabled: boolean("personalisation_enabled").notNull().default(false),
  maxMemoriesPerUser: integer("max_memories_per_user").notNull().default(100),
  memoryRetentionDays: integer("memory_retention_days"),
  autoExtractMemories: boolean("auto_extract_memories").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
})
