import { pgTable, uuid, varchar, integer, boolean, timestamp, text, index } from "drizzle-orm/pg-core"
import { tenantTable } from "./tenant.sql"
import { userTable } from "./user.sql"

export const enrollmentTokenTable = pgTable(
  "enrollment_token",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenantTable.id, { onDelete: "cascade" }),
    tokenClass: varchar("token_class", { length: 16, enum: ["link", "bulk", "bot_replica"] }).notNull(),
    enrollmentKeyEnc: text("enrollment_key_enc").notNull(),
    label: varchar("label", { length: 255 }).notNull(),
    maxActivations: integer("max_activations").notNull().default(0),
    activationCount: integer("activation_count").notNull().default(0),
    hourlyCap: integer("hourly_cap"),
    usageAlertedAt: timestamp("usage_alerted_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    makRequirement: varchar("mak_requirement", { length: 16, enum: ["optional", "required"] })
      .notNull()
      .default("optional"),
    botHostId: uuid("bot_host_id"),
    revoked: boolean("revoked").notNull().default(false),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    revokedBy: uuid("revoked_by").references(() => userTable.id, { onDelete: "set null" }),
    createdBy: uuid("created_by").notNull(),
    createdByEmail: varchar("created_by_email", { length: 320 }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    index("enrollment_token_tenant_idx").on(table.tenantId),
    index("enrollment_token_expires_idx").on(table.expiresAt),
  ],
)
