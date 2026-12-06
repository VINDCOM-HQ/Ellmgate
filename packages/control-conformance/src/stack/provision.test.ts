import { describe, expect, it } from "bun:test"
import {
  BUILT_IN_ROLE_PRESETS,
  consolePresetsFrom,
  mcpToolGlobs,
  personaPermission,
  pluginToolGlobs,
} from "./provision"

const ROLES = [
  { id: "11111111-1111-4111-8111-111111111111", name: "User", isSystem: true },
  { id: "22222222-2222-4222-8222-222222222222", name: "Developer", isSystem: true },
  { id: "33333333-3333-4333-8333-333333333333", name: "Global Administrator", isSystem: true },
  { id: "44444444-4444-4444-8444-444444444444", name: "Global Administrator", isSystem: false },
]

const USERS = [
  { id: "55555555-5555-4555-8555-555555555555", email: "member@example.com", isOwner: false },
  { id: "66666666-6666-4666-8666-666666666666", email: "owner@example.com", isOwner: true },
]

describe("console presets", () => {
  it("names the built-in role ids and the owner's user id", () => {
    expect(consolePresetsFrom(ROLES, USERS)).toEqual({
      userRoleId: "11111111-1111-4111-8111-111111111111",
      developerRoleId: "22222222-2222-4222-8222-222222222222",
      globalAdministratorRoleId: "33333333-3333-4333-8333-333333333333",
      ownerUserId: "66666666-6666-4666-8666-666666666666",
    })
  })

  it("never takes a custom role that shares a built-in role's name", () => {
    const custom = ROLES.filter((role) => role.isSystem === false || role.name !== "Global Administrator")
    expect(() => consolePresetsFrom(custom, USERS)).toThrow("the built-in Global Administrator role was not found")
  })

  it("refuses a console without an owner", () => {
    expect(() =>
      consolePresetsFrom(
        ROLES,
        USERS.filter((user) => user.isOwner === false),
      ),
    ).toThrow("the console owner account was not found")
  })

  it("keeps the historical userRoleId preset", () => {
    expect(BUILT_IN_ROLE_PRESETS.userRoleId).toBe("User")
  })
})

describe("the conformance persona", () => {
  it("offers no gateway tools unless a pack contributes one", () => {
    expect(personaPermission([])).toEqual({ "*": "deny" })
    expect(personaPermission(["web_fetch"])).toEqual({ "*": "deny", web_fetch: "allow" })
  })

  it("admits the tools of every fake MCP server, since a persona deny now blocks MCP tools on every surface", () => {
    expect(mcpToolGlobs(["lookup", "vault", "lookup", "ledger"])).toEqual(["ledger_*", "lookup_*", "vault_*"])
    expect(personaPermission(mcpToolGlobs(["lookup"]))).toEqual({ "*": "deny", "lookup_*": "allow" })
    expect(mcpToolGlobs([])).toEqual([])
  })

  it("admits the tools of every declarative plugin a turn names, since a persona deny now blocks plugin tools on the gateway too", () => {
    expect(pluginToolGlobs(["conformance-plugin", "conformance-plugin"])).toEqual(["conformance-plugin_*"])
    expect(pluginToolGlobs([])).toEqual([])
  })
})
