import { AsyncLocalStorage } from "node:async_hooks"
import type { SQLWrapper } from "drizzle-orm"

export type RlsTransactionClient = {
  execute: (query: string | SQLWrapper) => Promise<unknown>
}

type RlsScope = {
  tx: RlsTransactionClient
  mode: "tenant" | "bypass"
  tenantId?: string
}

const rlsScopeStorage = new AsyncLocalStorage<RlsScope>()

export function getActiveRlsTransaction(): RlsTransactionClient | null {
  return rlsScopeStorage.getStore()?.tx ?? null
}

export function runWithRlsScope<T>(scope: RlsScope, fn: () => T): T {
  return rlsScopeStorage.run(scope, fn)
}

export function getActiveRlsScope(): RlsScope | null {
  return rlsScopeStorage.getStore() ?? null
}
