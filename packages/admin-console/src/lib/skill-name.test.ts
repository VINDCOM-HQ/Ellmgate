import { describe, expect, test } from "bun:test"
import { SKILL_RENAME_REASON_TEXT, skillNeedsRename, skillRenameReasons } from "./skill-name"

describe("skillNeedsRename", () => {
  test.each([
    ["CON"],
    ["prn"],
    ["Aux"],
    ["NUL"],
    ["com0"],
    ["LPT9"],
    [".."],
    ["a b"],
    ["a/b"],
    [""],
    ["x".repeat(129)],
  ])("flags %s", (name) => {
    expect(skillNeedsRename(name)).toBe(true)
  })

  test.each([["code-review"], ["skill_2"], ["CONSOLE"], ["com10"], ["x".repeat(128)]])("accepts %s", (name) => {
    expect(skillNeedsRename(name)).toBe(false)
  })
})

function skill(id: string, name: string, createdAt: string, disabled = false) {
  return { id, name, createdAt, disabled }
}

describe("skillRenameReasons", () => {
  test("marks an invalid name", () => {
    expect(skillRenameReasons([skill("con", "CON", "2026-01-01T00:00:00.000Z")])).toEqual(
      new Map([["con", "invalid_name"]]),
    )
  })

  test("keeps the oldest of a case-duplicate pair and marks the rest", () => {
    const reasons = skillRenameReasons([
      skill("b", "foo", "2026-02-01T00:00:00.000Z"),
      skill("a", "Foo", "2026-01-01T00:00:00.000Z"),
      skill("c", "FOO", "2026-03-01T00:00:00.000Z"),
    ])
    expect(reasons).toEqual(
      new Map([
        ["b", "case_duplicate"],
        ["c", "case_duplicate"],
      ]),
    )
  })

  test("breaks a created_at tie by id", () => {
    const reasons = skillRenameReasons([
      skill("z", "foo", "2026-01-01T00:00:00.000Z"),
      skill("m", "Foo", "2026-01-01T00:00:00.000Z"),
    ])
    expect(reasons).toEqual(new Map([["z", "case_duplicate"]]))
  })

  test("ignores disabled skills when finding duplicates and does not mark them", () => {
    const reasons = skillRenameReasons([
      skill("a", "Foo", "2026-01-01T00:00:00.000Z", true),
      skill("b", "foo", "2026-02-01T00:00:00.000Z"),
      skill("c", "CON", "2026-02-01T00:00:00.000Z", true),
    ])
    expect(reasons).toEqual(new Map())
  })

  test("an invalid name never counts as the kept copy of a duplicate", () => {
    const reasons = skillRenameReasons([
      skill("a", "a b", "2026-01-01T00:00:00.000Z"),
      skill("b", "ok", "2026-02-01T00:00:00.000Z"),
    ])
    expect(reasons).toEqual(new Map([["a", "invalid_name"]]))
  })

  test("invalid created_at values still fall through to the id tie-break", () => {
    const reasons = skillRenameReasons([skill("z", "foo", "not-a-date"), skill("m", "Foo", "also-not-a-date")])
    expect(reasons).toEqual(new Map([["z", "case_duplicate"]]))
  })

  test("a valid created_at is older than an invalid one", () => {
    const reasons = skillRenameReasons([skill("a", "foo", "not-a-date"), skill("b", "Foo", "2026-01-01T00:00:00.000Z")])
    expect(reasons).toEqual(new Map([["a", "case_duplicate"]]))
  })

  test("explains each reason", () => {
    expect(SKILL_RENAME_REASON_TEXT.invalid_name).toContain("CON")
    expect(SKILL_RENAME_REASON_TEXT.case_duplicate).toContain("differs only by case")
  })
})
