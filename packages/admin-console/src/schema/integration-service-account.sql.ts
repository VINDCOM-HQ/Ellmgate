import { boolean, foreignKey, pgTable, timestamp, unique, uuid, varchar } from "drizzle-orm/pg-core"
import { tenantTable } from "./tenant.sql"
import { userTable } from "./user.sql"

export const integrationServiceAccountTable = pgTable(
  "integration_service_account",
  {
    id: uuid("id").primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenantTable.id, { onDelete: "cascade" }),
    actingUserId: uuid("acting_user_id").notNull(),
    label: varchar("label", { length: 255 }).notNull(),
    enabled: boolean("enabled").notNull().default(true),
    createdBy: uuid("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    unique("integration_service_account_acting_user_uniq").on(table.tenantId, table.actingUserId),
    unique("integration_service_account_binding_uniq").on(table.tenantId, table.id, table.actingUserId),
    foreignKey({
      name: "integration_service_account_acting_user_fk",
      columns: [table.actingUserId, table.tenantId],
      foreignColumns: [userTable.id, userTable.tenantId],
    }).onDelete("cascade"),
  ],
)
