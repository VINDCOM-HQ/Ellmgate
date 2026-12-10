import { index, jsonb, pgTable, primaryKey, timestamp, uuid, varchar, check } from "drizzle-orm/pg-core"
import { sql } from "drizzle-orm"
import { tenantTable } from "./tenant.sql"

export const auditIngestReceiptTable = pgTable(
  "audit_ingest_receipt",
  {
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenantTable.id, { onDelete: "cascade" }),
    route: varchar("route", { length: 128 }).notNull(),
    idempotencyKey: varchar("idempotency_key", { length: 128 }).notNull(),
    fingerprint: varchar("fingerprint", { length: 64 }).notNull(),
    reply: jsonb("reply"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: "audit_ingest_receipt_pkey", columns: [t.tenantId, t.route, t.idempotencyKey] }),
    index("audit_ingest_receipt_created_idx").on(t.tenantId, t.createdAt),
    check("audit_ingest_receipt_route_shape", sql`${t.route} ~ '^[A-Za-z0-9_.:-]{1,128}$'`),
    check("audit_ingest_receipt_key_shape", sql`${t.idempotencyKey} ~ '^[A-Za-z0-9_-]{16,128}$'`),
  ],
)
