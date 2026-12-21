import { bigint, pgTable, primaryKey, text, uuid, varchar } from "drizzle-orm/pg-core"
import type { ReleaseChannel, ReleaseEdition } from "@vindcom/platform-core/version/release-catalog"
import { tenantTable } from "./tenant.sql"

export const releaseCatalogTable = pgTable("release_catalog", {
  tenantId: uuid("tenant_id").notNull().references(() => tenantTable.id, { onDelete: "cascade" }),
  edition: varchar("edition", { length: 16 }).$type<ReleaseEdition>().notNull(),
  channel: varchar("channel", { length: 8 }).$type<ReleaseChannel>().notNull(),
  revision: bigint("revision", { mode: "number" }).notNull(),
  payloadHash: varchar("payload_hash", { length: 64 }).notNull(),
  signed: text("signed").notNull(),
}, (table) => [primaryKey({ columns: [table.tenantId, table.edition, table.channel] })])
