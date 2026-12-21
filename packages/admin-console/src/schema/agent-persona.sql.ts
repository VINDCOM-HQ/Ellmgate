import { pgTable, uuid, varchar, boolean, text, timestamp, jsonb, index } from "drizzle-orm/pg-core"
import type { AgentHarness } from "@vindcom/platform-core/schemas/agent-harness"
import { tenantTable } from "./tenant.sql"

export const agentPersonaTable = pgTable(
  "agent_persona",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenantTable.id, { onDelete: "cascade" }),
    name: varchar("name", { length: 128 }).notNull(),
    description: varchar("description", { length: 1024 }),
    specialty: varchar("specialty", { length: 128 }),
    mode: varchar("mode", { length: 32 }).notNull().default("subagent"),
    prompt: text("prompt").notNull(),
    color: varchar("color", { length: 7 }),
    hidden: boolean("hidden").notNull().default(false),
    modelStrategy: varchar("model_strategy", { length: 32 }).notNull().default("inherit"),
    model: jsonb("model").$type<{ providerId: string; modelId: string }>(),
    routingRules: jsonb("routing_rules")
      .$type<
        Array<{
          conditions: Array<{ type: string; operator: string; value: string | number }>
          model: { providerId: string; modelId: string }
          priority: number
          label?: string
        }>
      >()
      .notNull()
      .default([]),
    permission: jsonb("permission").$type<Record<string, string | Record<string, string>>>().notNull().default({}),
    harness: jsonb("harness").$type<AgentHarness.Definition>(),
    formerBuiltIn: boolean("former_built_in").notNull().default(false),
    enabled: boolean("enabled").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    index("agent_persona_tenant_idx").on(table.tenantId),
    index("agent_persona_tenant_name_idx").on(table.tenantId, table.name),
  ],
)
