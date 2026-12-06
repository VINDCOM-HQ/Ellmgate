import { pgTable, uuid, varchar, boolean, integer, text, timestamp, unique } from "drizzle-orm/pg-core"
import { tenantTable } from "./tenant.sql"

export const mailSettingsTable = pgTable(
  "mail_settings",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenantTable.id, { onDelete: "cascade" }),
    enabled: boolean("enabled").notNull().default(false),
    host: varchar("host", { length: 253 }),
    port: integer("port").notNull().default(587),
    security: varchar("security", { length: 16 }).notNull().default("starttls"),
    username: varchar("username", { length: 256 }),
    passwordEnc: text("password_enc"),
    fromAddress: varchar("from_address", { length: 254 }),
    replyTo: varchar("reply_to", { length: 254 }),
    updatedBy: uuid("updated_by"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [unique("mail_settings_tenant_uniq").on(t.tenantId)],
)
