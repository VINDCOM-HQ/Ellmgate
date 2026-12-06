import { describe, it, expect, mock, beforeEach, afterAll } from "bun:test"

const TENANT_DB_ID = "11111111-1111-4111-8111-111111111111"
const ORPHAN_TENANT_ID = "97f92926-164d-44c2-9662-8fd8cb636a7d"
const IDP_DIRECTORY_ID = "19fc965a-3717-45d8-b034-8bb6af5ce603"

let tenantByIdResult: { id: string } | undefined
let idpLookupResult: { id: string } | undefined
let redisValue: string | null = null

import * as __actualEnv from "#runtime-env"
mock.module("#runtime-env", () => ({
  ...__actualEnv,
  env: () => ({}),
}))
mock.module("#schema", () => ({
  tenantTable: { id: "id", idpDirectoryId: "idpDirectoryId", entraDirectoryId: "entraDirectoryId" },
}))
mock.module("./redis", () => ({
  getCommandClient: async () => ({
    get: async (key: string) => (key === `tenant:idp:${TENANT_DB_ID}` ? redisValue : null),
    set: async (_key: string, value: string) => {
      redisValue = value
    },
    del: async () => 1,
  }),
}))
mock.module("#db", () => ({
  db: () => ({
    select() {
      return {
        from() {
          return {
            where(whereArg: unknown) {
              const whereJson = JSON.stringify(whereArg)
              const isDbIdLookup = whereJson.includes(TENANT_DB_ID) && !whereJson.includes("idpDirectoryId")
              const row = isDbIdLookup ? tenantByIdResult : idpLookupResult
              return {
                limit: async () => (row ? [row] : []),
              }
            },
          }
        },
      }
    },
  }),
}))

const { TenantCache } = await import("./tenant-cache")

describe("TenantCache.resolve", () => {
  beforeEach(() => {
    tenantByIdResult = undefined
    idpLookupResult = undefined
    redisValue = ORPHAN_TENANT_ID
  })

  it("prefers database tenant id over cached idp mapping for integration keys", async () => {
    tenantByIdResult = { id: TENANT_DB_ID }
    const resolved = await TenantCache.resolve(TENANT_DB_ID)
    expect(resolved).toBe(TENANT_DB_ID)
  })

  it("resolves idp directory id when database id lookup misses", async () => {
    idpLookupResult = { id: TENANT_DB_ID }
    const resolved = await TenantCache.resolve(IDP_DIRECTORY_ID)
    expect(resolved).toBe(TENANT_DB_ID)
  })
})

afterAll(() => {
  mock.restore()
})
