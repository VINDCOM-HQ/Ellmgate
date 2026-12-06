import {
  boolean,
  char,
  foreignKey,
  integer,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
  varchar,
} from "drizzle-orm/pg-core"
import { roleTable } from "./role.sql"
import { tenantTable } from "./tenant.sql"
import { userTable } from "./user.sql"

export const agentsMdTemplateTable = pgTable(
  "agents_md_template",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenantTable.id, { onDelete: "cascade" }),
    name: varchar("name", { length: 128 }).notNull(),
    description: varchar("description", { length: 512 }).notNull().default(""),
    content: text("content").notNull(),
    contentSha256: char("content_sha256", { length: 64 }).notNull(),
    isDefault: boolean("is_default").notNull().default(false),
    createdBy: varchar("created_by", { length: 512 }),
    updatedBy: varchar("updated_by", { length: 512 }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    unique("agents_md_template_tenant_name_uniq").on(t.tenantId, t.name),
    unique("agents_md_template_tenant_id_uniq").on(t.tenantId, t.id),
  ],
)

export const agentsMdUserAssignmentTable = pgTable(
  "agents_md_user_assignment",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenantTable.id, { onDelete: "cascade" }),
    templateId: uuid("template_id").notNull(),
    userId: uuid("user_id")
      .notNull()
      .references(() => userTable.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    unique("agents_md_user_assignment_tenant_user_uniq").on(t.tenantId, t.userId),
    foreignKey({
      name: "agents_md_user_assignment_template_fk",
      columns: [t.tenantId, t.templateId],
      foreignColumns: [agentsMdTemplateTable.tenantId, agentsMdTemplateTable.id],
    }).onDelete("cascade"),
  ],
)

export const agentsMdRoleAssignmentTable = pgTable(
  "agents_md_role_assignment",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenantTable.id, { onDelete: "cascade" }),
    templateId: uuid("template_id").notNull(),
    roleId: uuid("role_id")
      .notNull()
      .references(() => roleTable.id, { onDelete: "cascade" }),
    priority: integer("priority").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    unique("agents_md_role_assignment_tenant_role_uniq").on(t.tenantId, t.roleId),
    foreignKey({
      name: "agents_md_role_assignment_template_fk",
      columns: [t.tenantId, t.templateId],
      foreignColumns: [agentsMdTemplateTable.tenantId, agentsMdTemplateTable.id],
    }).onDelete("cascade"),
  ],
)
