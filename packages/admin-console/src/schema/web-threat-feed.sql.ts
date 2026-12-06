import type { ThreatFeedErrorCode } from "@vindcom/platform-core/enterprise-contracts/web-threat-feeds"
import {
  boolean,
  customType,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
  varchar,
} from "drizzle-orm/pg-core"
import { tenantTable } from "./tenant.sql"

const bytea = customType<{ data: Uint8Array; driverData: Uint8Array }>({
  dataType: () => "bytea",
})

export type WebThreatFeedFormat = "domains" | "hosts"
export type WebThreatFeedStatus = "never" | "ok" | "unchanged" | "error"

export interface WebThreatFeedDiff {
  readonly added: number
  readonly removed: number
  readonly addedSample: readonly string[]
  readonly removedSample: readonly string[]
  readonly invalidLines: number
  readonly safetyNetSkipped: number
}

export const webThreatFeedTable = pgTable(
  "web_threat_feed",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenantTable.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    url: text("url").notNull(),
    format: text("format").$type<WebThreatFeedFormat>().notNull().default("domains"),
    enabled: boolean("enabled").notNull().default(true),
    autoActivate: boolean("auto_activate").notNull().default(false),
    refreshMinutes: integer("refresh_minutes").notNull().default(1440),
    lastFetchedAt: timestamp("last_fetched_at", { withTimezone: true }),
    lastStatus: text("last_status").$type<WebThreatFeedStatus>().notNull().default("never"),
    lastErrorCode: text("last_error_code").$type<ThreatFeedErrorCode>(),
    lastSha256: text("last_sha256"),
    lastEtag: varchar("last_etag", { length: 512 }),
    lastModified: varchar("last_modified", { length: 64 }),
    lastInvalidLines: integer("last_invalid_lines").notNull().default(0),
    activeSha256: text("active_sha256"),
    pendingSha256: text("pending_sha256"),
    activeEntryCount: integer("active_entry_count").notNull().default(0),
    pendingEntryCount: integer("pending_entry_count").notNull().default(0),
    pendingDiff: jsonb("pending_diff").$type<WebThreatFeedDiff>(),
    activatedAt: timestamp("activated_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [index("web_threat_feed_tenant_idx").on(table.tenantId, table.createdAt)],
)

export type WebThreatFeedPackKind = "feed" | "combined"

export const webThreatFeedPackTable = pgTable(
  "web_threat_feed_pack",
  {
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenantTable.id, { onDelete: "cascade" }),
    sha256: text("sha256").notNull(),
    kind: text("kind").$type<WebThreatFeedPackKind>().notNull(),
    bytes: bytea("bytes").notNull(),
    entryCount: integer("entry_count").notNull(),
    isActive: boolean("is_active").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.tenantId, table.kind, table.sha256] })],
)
