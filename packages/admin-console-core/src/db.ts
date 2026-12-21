import { drizzle } from "drizzle-orm/postgres-js"
import postgres from "postgres"
import { getActiveRlsTransaction } from "./rls-scope-storage"
import { postgresTlsOptions } from "./postgres-tls"
import { ProcessSingleton } from "./process-singleton"

let _client: ReturnType<typeof postgres> | undefined
let _db: ReturnType<typeof drizzle> | undefined
let _overrideDatabaseUrl: string | undefined
let _resolvedDatabaseUrl: string | undefined

export function initDbForScripts(databaseUrl: string): void {
  _overrideDatabaseUrl = databaseUrl
  _resolvedDatabaseUrl = databaseUrl
}

function resolveDatabaseUrl(): string {
  if (_resolvedDatabaseUrl) return _resolvedDatabaseUrl
  if (_overrideDatabaseUrl) {
    _resolvedDatabaseUrl = _overrideDatabaseUrl
    return _resolvedDatabaseUrl
  }

  const url = process.env.DATABASE_URL
  if (!url) {
    throw new Error("DATABASE_URL is not configured")
  }
  _resolvedDatabaseUrl = url
  return url
}

function getClient() {
  if (!_client) {
    const url = resolveDatabaseUrl()
    _client = ProcessSingleton.get(`postgres:${url}`, () =>
      postgres(url, {
        ...postgresTlsOptions(url),
        max: 10,
        idle_timeout: 20,
        connect_timeout: 10,
      }),
    )
  }
  return _client
}

export function db(): ReturnType<typeof drizzle> {
  const rlsTx = getActiveRlsTransaction()
  if (rlsTx) {
    return rlsTx as unknown as ReturnType<typeof drizzle>
  }
  if (!_db) {
    _db = drizzle(getClient())
  }
  return _db
}

export type Database = ReturnType<typeof db>
