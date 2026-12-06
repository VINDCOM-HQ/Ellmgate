import { describe, expect, it } from "bun:test"
import {
  EMPTY_IDENTITY_PROVIDER_FORM,
  identityProviderConnectionTestBody,
  identityProviderPatchBody,
  identityProviderSaveBody,
  linesToList,
  listToLines,
} from "./identity-provider-form"

const FORM = {
  ...EMPTY_IDENTITY_PROVIDER_FORM,
  provider: "oidc",
  adminClientId: " console-client ",
  adminClientSecret: "",
  agentClientIds: "agent-a\nagent-b, agent-a",
  webuiClientId: " webui-client ",
  discoveryUrl: " https://idp.example.test/.well-known/openid-configuration ",
  claimUserId: "oid",
  claimEmail: "upn",
  claimGroups: "roles",
  enabled: true,
}

describe("identity provider save", () => {
  it("sends the provider, discovery, client ids, claim names and the enabled switch that moves sign-in to the IdP", () => {
    const body = identityProviderSaveBody(FORM)
    expect(body).toMatchObject({
      provider: "oidc",
      adminClientId: "console-client",
      agentClientIds: ["agent-a", "agent-b", "agent-a"],
      webuiClientId: "webui-client",
      discoveryUrl: "https://idp.example.test/.well-known/openid-configuration",
      claimUserId: "oid",
      claimEmail: "upn",
      claimGroups: "roles",
      enabled: true,
    })
    expect(identityProviderSaveBody(FORM, { enabled: false }).enabled).toBe(false)
  })

  it("sends a client secret only when one was typed, so a blank field keeps the stored secret", () => {
    expect(identityProviderSaveBody(FORM)).not.toHaveProperty("adminClientSecret")
    expect(identityProviderSaveBody(FORM)).not.toHaveProperty("webuiClientSecret")
    expect(identityProviderSaveBody({ ...FORM, adminClientSecret: "typed" })).toMatchObject({
      adminClientSecret: "typed",
    })
  })

  it("adds the owner password step-up only when the owner typed it for a WebUI client change", () => {
    expect(identityProviderPatchBody(FORM, "")).not.toHaveProperty("password")
    expect(identityProviderPatchBody({ ...FORM, webuiClientId: "new-webui" }, "owner-password")).toMatchObject({
      webuiClientId: "new-webui",
      password: "owner-password",
    })
  })

  it("reads and writes list fields one per line", () => {
    expect(linesToList(" a ,b\n\n c ")).toEqual(["a", "b", "c"])
    expect(listToLines(["a", "b"])).toBe("a\nb")
  })
})

describe("identity provider connection test", () => {
  it("checks the discovery and client without the enabled switch, secrets or claims, so nothing is saved", () => {
    const body = identityProviderConnectionTestBody({ ...FORM, adminClientSecret: "typed" })
    expect(body).toEqual({
      provider: "oidc",
      adminClientId: "console-client",
      tenantDirectoryId: "",
      domain: "",
      discoveryUrl: "https://idp.example.test/.well-known/openid-configuration",
      scopes: "",
    })
  })
})
