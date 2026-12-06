import { sql } from "drizzle-orm"
import { pgTable, uuid, varchar, boolean, timestamp, text, index, unique, uniqueIndex } from "drizzle-orm/pg-core"
import { tenantTable } from "./tenant.sql"

export const managedSkillTable = pgTable(
  "managed_skill",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenantTable.id, { onDelete: "cascade" }),
    name: varchar("name", { length: 128 }).notNull(),
    description: varchar("description", { length: 512 }).notNull(),
    content: text("content").notNull(),
    disabled: boolean("disabled").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    index("managed_skill_tenant_idx").on(table.tenantId),
    unique("managed_skill_tenant_name_uniq").on(table.tenantId, table.name),
    uniqueIndex("managed_skill_tenant_lower_name_uniq").on(table.tenantId, sql`lower(${table.name})`),
  ],
)
