import { describe, expect, it } from "bun:test"
import { idpSubjectSpace } from "./subject-space"

describe("idpSubjectSpace", () => {
  it("places an Entra subject in the Entra object id space", () => {
    expect(idpSubjectSpace("entra")).toBe("entra")
  })

  it("places a local password browser session, whose subject is local:<email>, in the IdP user id space", () => {
    expect(idpSubjectSpace("local")).toBe("idp")
  })

  it("places every other identity provider subject in the IdP user id space", () => {
    for (const provider of ["google", "okta", "auth0", "keycloak", "oidc", undefined]) {
      expect(idpSubjectSpace(provider)).toBe("idp")
    }
  })
})
