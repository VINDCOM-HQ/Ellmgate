import { pgTable, uuid, varchar, boolean, timestamp, jsonb, index, uniqueIndex } from "drizzle-orm/pg-core"
import { tenantTable } from "./tenant.sql"

export const mcpAuthorizationServerTable = pgTable(
  "mcp_authorization_server",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenantTable.id, { onDelete: "cascade" }),
    issuer: varchar("issuer", { length: 2048 }).notNull(),
    authorizationEndpoint: varchar("authorization_endpoint", { length: 2048 }).notNull(),
    tokenEndpoint: varchar("token_endpoint", { length: 2048 }).notNull(),
    revocationEndpoint: varchar("revocation_endpoint", { length: 2048 }),
    registrationEndpoint: varchar("registration_endpoint", { length: 2048 }),
    jwksUri: varchar("jwks_uri", { length: 2048 }),
    scopesSupported: jsonb("scopes_supported").$type<string[]>().notNull().default([]),
    codeChallengeMethodsSupported: jsonb("code_challenge_methods_supported").$type<string[]>().notNull().default([]),
    issuerParameterSupported: boolean("issuer_parameter_supported").notNull().default(false),
    cimdSupported: boolean("cimd_supported").notNull().default(false),
    idJagProfileSupported: boolean("id_jag_profile_supported").notNull().default(false),
    discoverySource: varchar("discovery_source", { length: 48 }).notNull(),
    pinnedOrigin: varchar("pinned_origin", { length: 512 }).notNull(),
    prmMetadata: jsonb("prm_metadata").$type<Record<string, unknown>>(),
    asMetadata: jsonb("as_metadata").$type<Record<string, unknown>>(),
    metadataHash: varchar("metadata_hash", { length: 64 }).notNull(),
    fetchedAt: timestamp("fetched_at", { withTimezone: true }).notNull().defaultNow(),
    driftDetectedAt: timestamp("drift_detected_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    uniqueIndex("mcp_authorization_server_tenant_issuer_uniq").on(table.tenantId, table.issuer),
    index("mcp_authorization_server_tenant_drift_idx").on(table.tenantId, table.driftDetectedAt),
  ],
)
