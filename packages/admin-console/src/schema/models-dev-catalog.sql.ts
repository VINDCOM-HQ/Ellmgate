import { pgTable, uuid, jsonb, timestamp, varchar } from "drizzle-orm/pg-core"

export const modelsDevCatalogTable = pgTable("models_dev_catalog", {
  id: uuid("id").defaultRandom().primaryKey(),
  data: jsonb("data").$type<Record<string, unknown>>().notNull(),
  etag: varchar("etag", { length: 512 }),
  fetchedAt: timestamp("fetched_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
})
