import { pgTable, uuid, varchar, timestamp, index, uniqueIndex } from "drizzle-orm/pg-core"
import { roleTable } from "./role.sql"
import { tenantTable } from "./tenant.sql"

export const roleSubjectAssignmentTable = pgTable(
  "role_subject_assignment",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenantTable.id, { onDelete: "cascade" }),
    roleId: uuid("role_id")
      .notNull()
      .references(() => roleTable.id, { onDelete: "cascade" }),
    subjectId: varchar("subject_id", { length: 512 }).notNull(),
    status: varchar("status", { length: 32 }).$type<"active" | "revoked" | "suspended">().notNull().default("active"),
    source: varchar("source", { length: 64 }).notNull(),
    assignedBy: varchar("assigned_by", { length: 512 }).notNull(),
    reason: varchar("reason", { length: 1000 }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    index("role_subject_assignment_tenant_idx").on(table.tenantId),
    index("role_subject_assignment_tenant_subject_idx").on(table.tenantId, table.subjectId),
    uniqueIndex("role_subject_assignment_role_subject_idx").on(table.roleId, table.subjectId),
  ],
)
