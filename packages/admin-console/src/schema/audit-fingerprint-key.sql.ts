import { check, integer, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core"
import { sql } from "drizzle-orm"
import { tenantTable } from "./tenant.sql"

export const auditFingerprintKeyTable = pgTable(
  "audit_fingerprint_key",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenantTable.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    keyEnc: text("key_enc").notNull(),
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("audit_fingerprint_key_tenant_version_uniq").on(t.tenantId, t.version),
    check("audit_fingerprint_key_version_range", sql`${t.version} BETWEEN 1 AND 1000000`),
  ],
)
