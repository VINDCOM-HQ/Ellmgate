import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { UserKeyDocuments } from "./user-key-documents"

type Section = { readonly valid: readonly unknown[]; readonly invalid: readonly { name: string; value: unknown }[] }

const fixture = JSON.parse(
  readFileSync(join(import.meta.dir, "..", "..", "test", "fixtures", "enrollment", "revocation-feed-v2.json"), "utf8"),
) as { readonly feedEntries: Section }

describe("revocation feed v2 entries (shared with the gateway)", () => {
  test("the fixture has cases to check", () => {
    expect(fixture.feedEntries.valid.length).toBeGreaterThan(0)
    expect(fixture.feedEntries.invalid.length).toBeGreaterThan(0)
  })

  test.each(fixture.feedEntries.valid.map((value, index) => [index, value] as const))(
    "accepts entry %d",
    (_, value) => {
      expect(UserKeyDocuments.RevocationEntryV2.safeParse(value).success).toBe(true)
    },
  )

  test.each(fixture.feedEntries.invalid.map((entry) => [entry.name, entry.value] as const))(
    "refuses %s",
    (_, value) => {
      expect(UserKeyDocuments.RevocationEntryV2.safeParse(value).success).toBe(false)
    },
  )
})
