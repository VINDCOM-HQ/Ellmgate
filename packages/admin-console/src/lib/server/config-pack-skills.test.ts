import { beforeEach, describe, expect, mock, test } from "bun:test"

type Row = Record<string, unknown>

const inserted: Row[] = []
let existing: Row[] = []
let insertError: Error | null = null
const logged: Array<{ message: string; context: unknown }> = []

mock.module("#lib/server/server-logger.ts", () => ({
  logger: {
    error: (message: string, context?: unknown) => logged.push({ message, context }),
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
        select: () => ({ from: () => ({ where: async () => existing }) }),
        insert: () => ({
          values: (values: Row) => ({
            returning: async () => {
              if (insertError) throw insertError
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

function packWithSkills(...names: string[]): string {
  return [
    "version: 1",
    "meta:",
    "  name: Skills",
    "skills:",
    ...names.flatMap((name) => [`  - name: ${JSON.stringify(name)}`, "    description: A skill", "    content: Body"]),
    "",
  ].join("\n")
}

beforeEach(() => {
  inserted.length = 0
  existing = []
  insertError = null
  logged.length = 0
})

describe("config pack skill names", () => {
  test.each([["../x"], [".."], ["CON"], ["nul"], ["Com1"], ["a/b"], ["a b"]])(
    "reports %s as an item error and stores nothing",
    async (name) => {
      const result = await applyPack(TENANT, packWithSkills(name), ["skills"], "overwrite")
      expect(result.skills?.created).toBe(0)
      expect(result.skills?.errors).toHaveLength(1)
      expect(result.skills?.errors[0]).toContain("Invalid skill name")
      expect(inserted).toEqual([])
    },
  )

  test("imports a valid name", async () => {
    const result = await applyPack(TENANT, packWithSkills("code-review_2"), ["skills"], "overwrite")
    expect(result.skills).toEqual({ created: 1, updated: 0, skipped: 0, errors: [] })
    expect(inserted).toHaveLength(1)
    expect(inserted[0]?.name).toBe("code-review_2")
  })

  test("keeps the valid items when one item in the section is invalid", async () => {
    const result = await applyPack(TENANT, packWithSkills("CON", "good"), ["skills"], "overwrite")
    expect(result.skills?.created).toBe(1)
    expect(result.skills?.errors).toHaveLength(1)
    expect(inserted.map((row) => row.name)).toEqual(["good"])
  })
})

describe("config pack skill names that differ only by case", () => {
  test("reports the later of two names in one pack as an item error", async () => {
    const result = await applyPack(TENANT, packWithSkills("Foo", "foo"), ["skills"], "overwrite")
    expect(result.skills?.created).toBe(1)
    expect(result.skills?.errors).toEqual(["foo: another item in this pack has the same name ignoring case"])
    expect(inserted.map((row) => row.name)).toEqual(["Foo"])
  })

  test("skips a name that already exists in another case", async () => {
    existing = [{ name: "foo" }]
    const result = await applyPack(TENANT, packWithSkills("Foo", "bar"), ["skills"], "skip")
    expect(result.skills).toEqual({ created: 1, updated: 0, skipped: 1, errors: [] })
    expect(inserted.map((row) => row.name)).toEqual(["bar"])
  })
})

describe("config pack transaction failures", () => {
  test("return a generic error and keep the database text server-side", async () => {
    insertError = new Error(
      'duplicate key value violates unique constraint "managed_skill_tenant_lower_name_uniq" DETAIL: Key (tenant_id, lower(name))',
    )
    const result = await applyPack(TENANT, packWithSkills("good"), ["skills"], "overwrite")
    expect(result.skills?.created).toBe(0)
    expect(result.skills?.errors).toEqual(["Transaction failed: the items could not be saved"])
    expect(JSON.stringify(result)).not.toContain("duplicate key")
    expect(JSON.stringify(result)).not.toContain("managed_skill")
    expect(logged).toHaveLength(1)
    expect(JSON.stringify(logged)).not.toContain("duplicate key")
  })
})
