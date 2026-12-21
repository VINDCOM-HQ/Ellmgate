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

function packWithAttachmentPolicy(name: string, ruleLines: readonly string[]): string {
  return [
    "version: 1",
    "meta:",
    "  name: Policies",
    "policies:",
    `  - name: ${JSON.stringify(name)}`,
    "    type: attachment",
    "    rules:",
    ...ruleLines,
    "",
  ].join("\n")
}

beforeEach(() => {
  inserted.length = 0
})

describe("config pack attachment policies", () => {
  test("a rule outside the gateway limits is an item error and nothing is stored", async () => {
    const pack = packWithAttachmentPolicy("Too big", ["      - maxFileBytes: 104857600"])
    const result = await applyPack(TENANT, pack, ["policies"], "overwrite")

    expect(result.policies?.created).toBe(0)
    expect(result.policies?.errors).toHaveLength(1)
    expect(result.policies?.errors[0]).toStartWith("Too big: rules.0.maxFileBytes:")
    expect(inserted).toEqual([])
  })

  test("a valid rule is imported", async () => {
    const pack = packWithAttachmentPolicy("Images only", [
      "      - allowAttachments: true",
      "        maxFileCount: 2",
      "        allowedMimeTypes: [image/png]",
    ])
    const result = await applyPack(TENANT, pack, ["policies"], "overwrite")

    expect(result.policies).toEqual({ created: 1, updated: 0, skipped: 0, errors: [] })
    expect(inserted.map((row) => row.type)).toEqual(["attachment"])
  })
})
