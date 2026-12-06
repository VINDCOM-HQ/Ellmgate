import { sql } from "drizzle-orm"
import { db, type Database } from "./db"
import { getActiveRlsScope, getActiveRlsTransaction, runWithRlsScope } from "./rls-scope-storage"
import { isBreakGlassActive } from "./rls-break-glass"

type TransactionClient = Parameters<Parameters<Database["transaction"]>[0]>[0]

export { getActiveRlsTransaction }

async function setTenantLocalConfig(tx: TransactionClient, tenantId: string): Promise<void> {
  await tx.execute(sql`SELECT set_config('app.tenant_id', ${tenantId}, true)`)
  await tx.execute(sql`SELECT set_config('app.rls_bypass', 'false', true)`)
}

async function setSystemRlsBypassLocal(tx: TransactionClient): Promise<void> {
  await tx.execute(sql`SELECT set_config('app.rls_bypass', 'true', true)`)
}

export async function runInTenantRlsScope<T>(tenantId: string, fn: (tx: TransactionClient) => Promise<T>): Promise<T> {
  if (isBreakGlassActive()) {
    return withSystemRlsBypass(fn)
  }

  const existing = getActiveRlsScope()
  if (existing) {
    if (existing.mode === "tenant" && existing.tenantId && existing.tenantId !== tenantId) {
      throw new Error("RLS tenant context mismatch")
    }
    await setTenantLocalConfig(existing.tx as TransactionClient, tenantId)
    return fn(existing.tx as TransactionClient)
  }

  return db().transaction(async (tx) => {
    await setTenantLocalConfig(tx, tenantId)
    return runWithRlsScope({ tx, mode: "tenant", tenantId }, () => fn(tx))
  })
}

export async function withTenantDbTransaction<T>(
  tenantId: string,
  fn: (tx: TransactionClient) => Promise<T>,
): Promise<T> {
  return runInTenantRlsScope(tenantId, fn)
}

export async function withSystemRlsBypass<T>(fn: (tx: TransactionClient) => Promise<T>): Promise<T> {
  const existing = getActiveRlsScope()
  if (existing) {
    await setSystemRlsBypassLocal(existing.tx as TransactionClient)
    return fn(existing.tx as TransactionClient)
  }

  return db().transaction(async (tx) => {
    await setSystemRlsBypassLocal(tx)
    return runWithRlsScope({ tx, mode: "bypass" }, () => fn(tx))
  })
}
