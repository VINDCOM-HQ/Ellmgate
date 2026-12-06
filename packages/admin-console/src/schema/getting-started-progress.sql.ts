import { pgTable, uuid, varchar, timestamp, index, uniqueIndex } from "drizzle-orm/pg-core"
import { tenantTable } from "./tenant.sql"
import { userTable } from "./user.sql"

export const gettingStartedTaskProgressTable = pgTable(
  "getting_started_task_progress",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenantTable.id, { onDelete: "cascade" }),
    taskId: varchar("task_id", { length: 64 }).notNull(),
    status: varchar("status", { length: 16 }).$type<"pending" | "complete">().notNull().default("pending"),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    completedByUserId: uuid("completed_by_user_id").references(() => userTable.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    uniqueIndex("getting_started_task_progress_tenant_task_unique_idx").on(table.tenantId, table.taskId),
    index("getting_started_task_progress_tenant_idx").on(table.tenantId),
  ],
)

export const gettingStartedUserStateTable = pgTable(
  "getting_started_user_state",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenantTable.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => userTable.id, { onDelete: "cascade" }),
    checklistDismissedAt: timestamp("checklist_dismissed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    uniqueIndex("getting_started_user_state_tenant_user_unique_idx").on(table.tenantId, table.userId),
    index("getting_started_user_state_tenant_idx").on(table.tenantId),
  ],
)
