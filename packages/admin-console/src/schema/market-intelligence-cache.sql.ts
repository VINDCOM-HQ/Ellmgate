import { pgTable, uuid, varchar, jsonb, timestamp, unique } from "drizzle-orm/pg-core"
import { tenantTable } from "./tenant.sql"

export const marketIntelligenceCacheTable = pgTable(
  "market_intelligence_cache",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenantTable.id, { onDelete: "cascade" }),
    dataset: varchar("dataset", { length: 64 }).notNull(),
    data: jsonb("data").notNull(),
    fetchedAt: timestamp("fetched_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [unique("market_intelligence_cache_tenant_dataset_uniq").on(table.tenantId, table.dataset)],
)
