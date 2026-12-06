import { describe, expect, mock, test } from "bun:test"

mock.module("#lib/server/service-principal.ts", () => ({ SERVICE_IDP_PREFIX: "svc:" }))
mock.module("#lib/server/integration-service-user.ts", () => ({ INTEGRATION_IDP_PREFIX: "int:" }))

const { isDirectoryMember, isGuestClaims } = await import("./directory-identity")

const TENANT = "33333333-3333-4333-8333-333333333333"
const OTHER = "44444444-4444-4444-8444-444444444444"
const ENTRA_V2 = `https://login.microsoftonline.com/${TENANT}/v2.0`
const ENTRA_V1 = `https://sts.windows.net/${TENANT}/`

describe("guest accounts", () => {
  test("Entra guests are recognised by marker, account type or a foreign identity provider", () => {
    expect(isGuestClaims({ iss: ENTRA_V2, preferred_username: "ada_example.com#EXT#@contoso.onmicrosoft.com" })).toBe(
      true,
    )
    expect(isGuestClaims({ iss: ENTRA_V2, acct: 1 })).toBe(true)
    expect(isGuestClaims({ iss: ENTRA_V2, idp: "live.com" })).toBe(true)
    expect(isGuestClaims({ iss: ENTRA_V2, idp: `https://sts.windows.net/${OTHER}/` })).toBe(true)
    expect(isGuestClaims({ iss: ENTRA_V1, idp: "https://accounts.google.com" })).toBe(true)
  })

  test("Entra members are not guests, whichever token version names the home tenant", () => {
    expect(isGuestClaims({ iss: ENTRA_V2, preferred_username: "ada@contoso.example", acct: 0 })).toBe(false)
    expect(isGuestClaims({ iss: ENTRA_V2, idp: ENTRA_V1 })).toBe(false)
    expect(isGuestClaims({ iss: ENTRA_V1, idp: ENTRA_V1 })).toBe(false)
  })

  test("Okta and Keycloak users with an idp claim are not guests", () => {
    expect(isGuestClaims({ iss: "https://contoso.okta.com/oauth2/default", idp: "0oa1b2c3d4EXAMPLE" })).toBe(false)
    expect(isGuestClaims({ iss: "https://sso.contoso.com/realms/staff", idp: "google" })).toBe(false)
    expect(isGuestClaims({ iss: "https://sso.contoso.com/realms/staff" })).toBe(false)
  })
})

describe("directory members", () => {
  const member = { authSource: "oidc", isGuest: false, email: "ada@contoso.example", idpUserId: "sub-ada" }

  test("a directory OIDC user who is not a guest is a member", () => {
    expect(isDirectoryMember(member)).toBe(true)
  })

  test("local accounts, guests and service or integration principals are not members", () => {
    expect(isDirectoryMember({ ...member, authSource: "local" })).toBe(false)
    expect(isDirectoryMember({ ...member, isGuest: true })).toBe(false)
    expect(isDirectoryMember({ ...member, email: "ada_example.com#EXT#@contoso.onmicrosoft.com" })).toBe(false)
    expect(isDirectoryMember({ ...member, idpUserId: "svc:evaluations" })).toBe(false)
    expect(isDirectoryMember({ ...member, idpUserId: "int:scim" })).toBe(false)
  })
})
