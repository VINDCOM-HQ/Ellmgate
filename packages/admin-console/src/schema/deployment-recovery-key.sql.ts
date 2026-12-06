import { boolean, pgTable, text, timestamp, uniqueIndex, uuid, varchar } from "drizzle-orm/pg-core"
import { tenantTable } from "./tenant.sql"

export const DEPLOYMENT_RECOVERY_KEY_SOURCES = ["setup", "generated", "rotated", "restored"] as const
export type DeploymentRecoveryKeySource = (typeof DEPLOYMENT_RECOVERY_KEY_SOURCES)[number]

export const deploymentRecoveryKeyTable = pgTable(
  "deployment_recovery_key",
  {
    tenantId: uuid("tenant_id")
      .primaryKey()
      .references(() => tenantTable.id, { onDelete: "cascade" }),
    kid: varchar("kid", { length: 32 }).notNull(),
    publicKey: text("public_key").notNull(),
    source: varchar("source", { length: 16 }).$type<DeploymentRecoveryKeySource>().notNull(),
    rotatedFromKid: varchar("rotated_from_kid", { length: 32 }),
    rotationSig: text("rotation_sig"),
    restoreEndorsementSig: text("restore_endorsement_sig"),
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex("deployment_recovery_key_kid_idx").on(table.kid)],
)

export const drRestorePendingTable = pgTable(
  "dr_restore_pending",
  {
    deploymentId: uuid("deployment_id").primaryKey(),
    singleton: boolean("singleton").notNull().default(true),
    recoveryKid: varchar("recovery_kid", { length: 32 }).notNull(),
    recoveryPublicKey: text("recovery_public_key").notNull(),
    signingKid: varchar("signing_kid", { length: 32 }).notNull(),
    signingPublicKey: text("signing_public_key").notNull(),
    signingPrivateKeyEnc: text("signing_private_key_enc").notNull(),
    wrappedDek: text("wrapped_dek").notNull(),
    dekProvider: text("dek_provider").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex("dr_restore_pending_singleton_idx").on(table.singleton)],
)
