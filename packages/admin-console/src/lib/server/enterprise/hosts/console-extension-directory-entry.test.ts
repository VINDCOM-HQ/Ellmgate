import { describe, expect, it } from "bun:test"
import { directoryEntry } from "./console-extension-directory-entry"

const ROW = {
  userId: "22220000-0000-4000-8000-000000000002",
  displayName: "Pat Example",
  email: "pat@corp.example",
  enabled: true,
  isOwner: false,
}

describe("console extension directory entry", () => {
  it("marks a local console account as local", () => {
    expect(directoryEntry({ ...ROW, authSource: "local" })).toEqual({ ...ROW, identitySource: "local" })
  })

  it("marks every other account as an identity provider account", () => {
    for (const authSource of ["oidc", "directory", "integration", ""]) {
      expect(directoryEntry({ ...ROW, authSource }).identitySource).toBe("idp")
    }
  })

  it("never carries the stored auth source itself", () => {
    expect(Object.keys(directoryEntry({ ...ROW, authSource: "local" })).sort()).toEqual([
      "displayName",
      "email",
      "enabled",
      "identitySource",
      "isOwner",
      "userId",
    ])
  })
})
