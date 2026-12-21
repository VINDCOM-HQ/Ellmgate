import { drizzle } from "drizzle-orm/postgres-js"
import postgres from "postgres"
import type { Database } from "./db"
import { postgresTlsOptions } from "./postgres-tls"
import { ProcessSingleton } from "./process-singleton"

let _readClient: ReturnType<typeof postgres> | undefined
let _readDb: ReturnType<typeof drizzle> | undefined

export function isReadReplicaUrlConfigured(): boolean {
  const url = process.env.DATABASE_READ_URL
  return typeof url === "string" && url.length > 0
}

export function resolveReadDatabaseUrl(): string | null {
  if (!isReadReplicaUrlConfigured()) return null
  return process.env.DATABASE_READ_URL ?? null
}

function readPoolKey(url: string): string {
  return `postgres-read:${url}`
}

function getReadClient() {
  const url = resolveReadDatabaseUrl()
  if (!url) {
    throw new Error("DATABASE_READ_URL is not configured")
  }
  if (!_readClient) {
    _readClient = ProcessSingleton.get(readPoolKey(url), () =>
      postgres(url, {
        ...postgresTlsOptions(url),
        max: 10,
        idle_timeout: 20,
        connect_timeout: 10,
      }),
    )
  }
  return _readClient
}

export function readDb(): Database {
  if (!_readDb) {
    _readDb = drizzle(getReadClient()) as unknown as Database
  }
  return _readDb
}

export function resetReadReplicaClientsForTests(): void {
  const url = resolveReadDatabaseUrl()
  if (url) ProcessSingleton.forget(readPoolKey(url))
  _readClient = undefined
  _readDb = undefined
}
