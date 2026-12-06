import { pgTable, uuid, text, integer, timestamp, index, boolean } from "drizzle-orm/pg-core"
import type { GatewayRecordsApi } from "@vindcom/platform-core/internal-api/gateway-records"
import { tenantTable } from "./tenant.sql"

export const webAccessEventTable = pgTable(
  "web_access_event",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenantTable.id, { onDelete: "cascade" }),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
    userSubject: text("user_subject").notNull(),
    kind: text("kind").notNull(),
    outcome: text("outcome").notNull(),
    host: text("host"),
    query: text("query"),
    category: text("category"),
    resultCount: integer("result_count"),
    withheldCount: integer("withheld_count"),
    detail: text("detail").$type<GatewayRecordsApi.WebAccessDetail>(),
    categoryId: text("category_id"),
    clientReported: boolean("client_reported").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("web_access_event_tenant_time_idx").on(table.tenantId, table.occurredAt.desc())],
)
