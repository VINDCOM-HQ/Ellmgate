import { pgTable, uuid, varchar, timestamp, jsonb, index, bigint } from "drizzle-orm/pg-core"
import { sql } from "drizzle-orm"
import { tenantTable } from "./tenant.sql"

export const auditTrailTable = pgTable(
  "audit_trail",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenantTable.id, { onDelete: "cascade" }),
    actorId: uuid("actor_id").notNull(),
    actorEmail: varchar("actor_email", { length: 320 }),
    action: varchar("action", { length: 128 }).notNull(),
    resource: varchar("resource", { length: 128 }).notNull(),
    resourceId: uuid("resource_id"),
    details: jsonb("details").$type<Record<string, unknown>>(),
    ipAddress: varchar("ip_address", { length: 45 }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    chainSeq: bigint("chain_seq", { mode: "number" }),
    prevHash: varchar("prev_hash", { length: 64 }),
    rowHash: varchar("row_hash", { length: 64 }),
    signature: varchar("signature", { length: 128 }),
    signedAt: varchar("signed_at", { length: 32 }),
  },
  (table) => [
    index("audit_tenant_idx").on(table.tenantId),
    index("audit_actor_idx").on(table.tenantId, table.actorId),
    index("audit_resource_idx").on(table.tenantId, table.resource),
    index("audit_created_idx").on(table.tenantId, table.createdAt),
    index("audit_tenant_action_created_idx").on(table.tenantId, table.action, table.createdAt),
    index("audit_pattern_fingerprint_idx")
      .on(table.tenantId, sql`((${table.details} -> 'eventDetails') ->> 'pattern')`)
      .where(sql`((${table.details} -> 'eventDetails') ->> 'pattern') IS NOT NULL`),
    index("audit_username_hash_idx")
      .on(table.tenantId, sql`(${table.details} ->> 'usernameHash')`)
      .where(sql`(${table.details} ->> 'usernameHash') IS NOT NULL`),
  ],
)

export const auditChainHeadTable = pgTable("audit_chain_head", {
  tenantId: uuid("tenant_id")
    .primaryKey()
    .references(() => tenantTable.id, { onDelete: "cascade" }),
  lastSeq: bigint("last_seq", { mode: "number" }).notNull().default(0),
  lastHash: varchar("last_hash", { length: 64 }).notNull(),
  genesisHash: varchar("genesis_hash", { length: 64 }).notNull(),
  prunedThroughSeq: bigint("pruned_through_seq", { mode: "number" }).notNull().default(0),
  prunedThroughHash: varchar("pruned_through_hash", { length: 64 }),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
})
