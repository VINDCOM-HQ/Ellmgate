import { sql } from "drizzle-orm"
import { pgTable, uuid, varchar, timestamp, index, uniqueIndex, jsonb, integer } from "drizzle-orm/pg-core"
import { tenantTable } from "./tenant.sql"
import { enrollmentTokenTable } from "./enrollment-token.sql"
import { userTable } from "./user.sql"

export type StoredMakPublicKey = {
  readonly kty: "EC"
  readonly crv: "P-256"
  readonly x: string
  readonly y: string
}

export const enrollmentActivationTable = pgTable(
  "enrollment_activation",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenantTable.id, { onDelete: "cascade" }),
    tokenId: uuid("token_id")
      .notNull()
      .references(() => enrollmentTokenTable.id, { onDelete: "cascade" }),
    status: varchar("status", { length: 16, enum: ["active", "revoked", "unenrolled"] })
      .notNull()
      .default("active"),
    deviceKeyPub: varchar("device_key_pub", { length: 43 }).notNull(),
    deviceKeyThumbprint: varchar("device_key_thumbprint", { length: 43 }).notNull(),
    hostname: varchar("hostname", { length: 255 }),
    platform: varchar("platform", { length: 64 }),
    arch: varchar("arch", { length: 32 }),
    agentVersion: varchar("agent_version", { length: 64 }),
    ipAddress: varchar("ip_address", { length: 45 }),
    lastHeartbeatAt: timestamp("last_heartbeat_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    revokedBy: uuid("revoked_by").references(() => userTable.id, { onDelete: "set null" }),
    unenrolledAt: timestamp("unenrolled_at", { withTimezone: true }),
    makPub: jsonb("mak_pub").$type<StoredMakPublicKey>(),
    makThumbprint: varchar("mak_thumbprint", { length: 43 }),
    makProtection: varchar("mak_protection", { length: 16, enum: ["tpm", "software"] }),
    makRegisteredAt: timestamp("mak_registered_at", { withTimezone: true }),
    userKeyCap: integer("user_key_cap"),
    scope: varchar("scope", { length: 16, enum: ["machine", "user", "bot_replica"] }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("enrollment_activation_tenant_idx").on(table.tenantId),
    index("enrollment_activation_token_idx").on(table.tokenId),
    index("enrollment_activation_tenant_status_idx").on(table.tenantId, table.status),
    index("enrollment_activation_token_created_idx").on(table.tokenId, table.createdAt),
    uniqueIndex("enrollment_activation_device_key_idx")
      .on(table.deviceKeyThumbprint)
      .where(sql`${table.deviceKeyThumbprint} IS NOT NULL`),
    uniqueIndex("enrollment_activation_mak_idx")
      .on(table.makThumbprint)
      .where(sql`${table.makThumbprint} IS NOT NULL`),
    uniqueIndex("enrollment_activation_id_tenant_idx").on(table.id, table.tenantId),
    index("enrollment_activation_revoked_feed_idx")
      .on(table.tenantId, table.revokedAt, table.id)
      .where(sql`${table.status} = 'revoked'`),
  ],
)
