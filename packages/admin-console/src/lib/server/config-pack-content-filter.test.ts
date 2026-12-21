import { beforeEach, describe, expect, mock, test } from "bun:test"
import { useUnlimitedEdition } from "#lib/server/edition-limit.test-support.ts"

useUnlimitedEdition()

type Row = Record<string, unknown>

const inserted: Row[] = []

mock.module("#lib/server/server-logger.ts", () => ({
  logger: {
    error: () => undefined,
    warn: () => undefined,
    info: () => undefined,
    debug: () => undefined,
  },
}))

mock.module("#db", () => ({
  db: () => ({
    transaction: async (run: (tx: unknown) => Promise<unknown>) =>
      run({
        delete: () => ({ where: async () => undefined }),
        select: () => ({ from: () => ({ where: async () => [] }) }),
        insert: () => ({
          values: (values: Row) => ({
            returning: async () => {
              inserted.push(values)
              return [values]
            },
          }),
        }),
      }),
  }),
  withTenantDbTransaction: async () => {
    throw new Error("Tenant transaction was not expected")
  },
}))

const { applyPack } = await import("./config-pack")

const TENANT = "11110000-0000-4000-8000-000000000001"

function packWithContentFilter(name: string, pattern: string): string {
  return [
    "version: 1",
    "meta:",
    "  name: Policies",
    "policies:",
    `  - name: ${JSON.stringify(name)}`,
    "    type: content_filter",
    "    rules:",
    `      - pattern: ${JSON.stringify(pattern)}`,
    "        reason: blocked",
    "",
  ].join("\n")
}

beforeEach(() => {
  inserted.length = 0
})

describe("config pack content-filter policies", () => {
  test("a rule RE2 cannot compile is an item error and nothing is stored", async () => {
    const result = await applyPack(TENANT, packWithContentFilter("Lookahead", "secret(?=s)"), ["policies"], "overwrite")

    expect(result.policies?.created).toBe(0)
    expect(result.policies?.errors).toEqual([
      "Lookahead: Rule 1: lookahead/lookbehind and backreferences are not supported; rewrite the rule without them",
    ])
    expect(inserted).toEqual([])
  })

  test("a compilable rule is imported", async () => {
    const result = await applyPack(TENANT, packWithContentFilter("Plain", "exfiltrate"), ["policies"], "overwrite")

    expect(result.policies).toEqual({ created: 1, updated: 0, skipped: 0, errors: [] })
    expect(inserted.map((row) => row.name)).toEqual(["Plain"])
  })
})
