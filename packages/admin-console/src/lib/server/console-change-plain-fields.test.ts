import { describe, expect, it } from "bun:test"
import { CONSOLE_CHANGE_PLAIN_FIELDS } from "@vindcom/platform-core/audit/console-change-plain-fields"
import { restorableResources, restoreTarget } from "./console-change-restore-targets"

const NEVER_RECORDED: Readonly<Record<string, readonly string[]>> = {}

const PARTLY_RECORDED: Readonly<Record<string, readonly string[]>> = {
  "declarative-plugins": ["manifest"],
}

function listed(resource: string, field: string): boolean {
  return (CONSOLE_CHANGE_PLAIN_FIELDS[resource] ?? []).includes(field)
}

function partlyListed(resource: string, field: string): boolean {
  return (CONSOLE_CHANGE_PLAIN_FIELDS[resource] ?? []).some((entry) => entry.startsWith(`${field}.`))
}

describe("console change plain field allowlist", () => {
  it("lists every restorable field that is not a secret, so restore keeps working", () => {
    const missing = restorableResources().flatMap((resource) => {
      const target = restoreTarget(resource)
      if (!target) return [`${resource}: no target`]
      const exempt = [...(NEVER_RECORDED[resource] ?? []), ...(PARTLY_RECORDED[resource] ?? [])]
      return target.fields
        .filter((field) => !target.secretFields.includes(field) && !exempt.includes(field) && !listed(resource, field))
        .map((field) => `${resource}.${field}`)
    })
    expect(missing).toEqual([])
  })

  it("keeps fields that hold commands, arguments, environment and secrets off the list", () => {
    const leaked = restorableResources().flatMap((resource) => {
      const target = restoreTarget(resource)
      const never = [...(target?.secretFields ?? []), ...(NEVER_RECORDED[resource] ?? []), "env", "args", "command"]
      return never
        .filter((field) => listed(resource, field) || partlyListed(resource, field))
        .map((field) => `${resource}.${field}`)
    })
    expect(leaked).toEqual([])
  })

  it("records a partly recorded field only through nested entries", () => {
    for (const [resource, fields] of Object.entries(PARTLY_RECORDED)) {
      for (const field of fields) {
        expect(listed(resource, field)).toBe(false)
        expect(partlyListed(resource, field)).toBe(true)
      }
    }
  })
})
