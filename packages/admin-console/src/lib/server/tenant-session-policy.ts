import { eq } from "drizzle-orm"
import { Tenant } from "@vindcom/platform-core/schemas/tenant"
import { db } from "#db"
import { tenantTable } from "#schema"

export type StoredSessionPolicy = {
  readonly pciMode: boolean
  readonly consoleIdleTimeoutMinutes: number
}

export type SessionPolicyChange = {
  readonly pciMode?: boolean
  readonly consoleIdleTimeoutMinutes?: number
}

export type SessionPolicyDecision =
  | { readonly ok: true; readonly adjustments: { readonly consoleIdleTimeoutMinutes?: number } }
  | { readonly ok: false; readonly error: string }

export const PCI_IDLE_LIMIT_MESSAGE = `PCI mode limits the admin console idle timeout to ${Tenant.PCI_MAX_CONSOLE_IDLE_TIMEOUT_MINUTES} minutes.`

export async function readStoredSessionPolicy(tenantId: string): Promise<StoredSessionPolicy> {
  const [row] = await db()
    .select({ pciMode: tenantTable.pciMode, consoleIdleTimeoutMinutes: tenantTable.consoleIdleTimeoutMinutes })
    .from(tenantTable)
    .where(eq(tenantTable.id, tenantId))
    .limit(1)
  return {
    pciMode: row?.pciMode === true,
    consoleIdleTimeoutMinutes: row?.consoleIdleTimeoutMinutes ?? Tenant.DEFAULT_CONSOLE_IDLE_TIMEOUT_MINUTES,
  }
}

export function decideSessionPolicy(stored: StoredSessionPolicy, change: SessionPolicyChange): SessionPolicyDecision {
  const pciMode = change.pciMode ?? stored.pciMode
  if (!pciMode) return { ok: true, adjustments: {} }
  const limit = Tenant.PCI_MAX_CONSOLE_IDLE_TIMEOUT_MINUTES
  if (change.consoleIdleTimeoutMinutes !== undefined) {
    return change.consoleIdleTimeoutMinutes > limit
      ? { ok: false, error: PCI_IDLE_LIMIT_MESSAGE }
      : { ok: true, adjustments: {} }
  }
  return stored.consoleIdleTimeoutMinutes > limit
    ? { ok: true, adjustments: { consoleIdleTimeoutMinutes: limit } }
    : { ok: true, adjustments: {} }
}
