import { pgTable, uuid, varchar, boolean, timestamp, jsonb, text, index, unique } from "drizzle-orm/pg-core"
import { tenantTable } from "./tenant.sql"

export const declarativePluginTable = pgTable(
  "declarative_plugin",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenantTable.id, { onDelete: "cascade" }),
    name: varchar("name", { length: 128 }).notNull(),
    description: varchar("description", { length: 512 }).notNull().default(""),
    manifest: jsonb("manifest").$type<Record<string, unknown>>().notNull(),
    allowedHosts: jsonb("allowed_hosts").$type<string[]>().notNull().default([]),
    secretsEnc: text("secrets_enc"),
    enabled: boolean("enabled").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    index("declarative_plugin_tenant_idx").on(table.tenantId),
    unique("declarative_plugin_tenant_name_uniq").on(table.tenantId, table.name),
  ],
)
