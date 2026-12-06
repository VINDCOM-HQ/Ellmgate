import { pgTable, uuid, varchar, text, jsonb, timestamp, boolean } from "drizzle-orm/pg-core"

export const localIssuerKeyTable = pgTable("local_issuer_key", {
  id: uuid("id").defaultRandom().primaryKey(),
  kid: varchar("kid", { length: 64 }).notNull().unique(),
  alg: varchar("alg", { length: 16 }).notNull().default("RS256"),
  privateKeyEnc: text("private_key_enc").notNull(),
  publicJwk: jsonb("public_jwk").notNull(),
  active: boolean("active").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
})
