import { describe, expect, it } from "bun:test"
import { ManagedSkill } from "./managed-skill"
import nameCases from "./managed-skill-name-cases.json"

const accepted = [...nameCases.accepted, "a".repeat(nameCases.maxLength)]
const rejected = [...nameCases.rejected, "a".repeat(nameCases.maxLength + 1)]
const reserved = nameCases.reserved

const body = { description: "A skill", content: "Do stuff" }

describe("ManagedSkill.Name", () => {
  it("accepts ordinary skill names", () => {
    for (const name of accepted) expect(ManagedSkill.Name.safeParse(name).success).toBe(true)
  })

  it("rejects traversal, absolute, separator, drive, device-namespace and NUL forms", () => {
    for (const name of rejected) expect(ManagedSkill.Name.safeParse(name).success).toBe(false)
  })

  it("rejects reserved Windows device names in any case", () => {
    for (const name of reserved) expect(ManagedSkill.Name.safeParse(name).success).toBe(false)
  })
})

describe("ManagedSkill schemas use the name allowlist", () => {
  it("rejects an unsafe name on create, update and the managed bootstrap shape", () => {
    for (const name of ["..", "CON", "C:\\Windows", "a/b"]) {
      expect(ManagedSkill.Create.safeParse({ ...body, name }).success).toBe(false)
      expect(ManagedSkill.Update.safeParse({ name }).success).toBe(false)
      expect(ManagedSkill.Managed.safeParse({ ...body, name }).success).toBe(false)
    }
  })

  it("accepts a safe name on create, update and the managed bootstrap shape", () => {
    expect(ManagedSkill.Create.safeParse({ ...body, name: "code-review" }).success).toBe(true)
    expect(ManagedSkill.Update.safeParse({ name: "code-review" }).success).toBe(true)
    expect(ManagedSkill.Managed.safeParse({ ...body, name: "code-review" }).success).toBe(true)
  })
})
