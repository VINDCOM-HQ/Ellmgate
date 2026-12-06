import { boolean, jsonb, pgTable, text, timestamp, unique, uuid, varchar } from "drizzle-orm/pg-core"
import { tenantTable } from "./tenant.sql"

export const networkProxySettingsTable = pgTable(
  "network_proxy_settings",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenantTable.id, { onDelete: "cascade" }),
    enabled: boolean("enabled").notNull().default(false),
    url: varchar("url", { length: 2048 }),
    bypass: jsonb("bypass").$type<string[]>().notNull().default([]),
    credentialsEnc: text("credentials_enc"),
    shareCredentialsWithTools: boolean("share_credentials_with_tools").notNull().default(false),
    proxyResolvesNames: boolean("proxy_resolves_names").notNull().default(false),
    trustedCaCertificates: jsonb("trusted_ca_certificates").$type<string[]>().notNull().default([]),
    updatedBy: uuid("updated_by"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [unique("network_proxy_settings_tenant_uniq").on(t.tenantId)],
)
