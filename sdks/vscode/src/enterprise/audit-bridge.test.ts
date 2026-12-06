import { describe, expect, it, mock } from "bun:test"

mock.module("vscode", () => ({}))

const { signedInEvents } = await import("./audit-bridge")

function state(hostname: string, userEmail: string, userDisplayName: string) {
  return {
    authConfig: { tenantId: "t", clientId: "c", adminConsoleUrl: "https://console.example.com", scopes: [] },
    adminConsoleUrl: "https://console.example.com",
    tenantId: "t",
    accessToken: "token",
    userEmail,
    userDisplayName,
    hostname,
    bootstrap: { userObjectId: "oid", userEmail, userDisplayName },
  }
}

describe("signedInEvents", () => {
  it("records the sign-in and, when the host does not match the user, the mismatch", () => {
    expect(signedInEvents(state("JDOE-LAPTOP", "jdoe@example.com", "J Doe"))).toEqual(["login_success"])
    expect(signedInEvents(state("BUILD-07", "jdoe@example.com", "J Doe"))).toEqual([
      "login_success",
      "upn_hostname_mismatch",
    ])
  })

  it("records only the sign-in when the host or the user is unknown", () => {
    expect(signedInEvents(state("", "jdoe@example.com", "J Doe"))).toEqual(["login_success"])
    expect(signedInEvents(state("BUILD-07", "", ""))).toEqual(["login_success"])
  })
})

describe("recordSignIn", () => {
  it("records the method the sign-in actually used", async () => {
    const { recordSignIn } = await import("./audit-bridge")
    const recorded: Array<[string, string | undefined]> = []
    recordSignIn(state("BUILD-07", "jdoe@example.com", "J Doe"), "device_code", (kind, reason) =>
      recorded.push([kind, reason]),
    )
    expect(recorded).toEqual([
      ["login_success", "device_code"],
      ["upn_hostname_mismatch", undefined],
    ])
  })
})
