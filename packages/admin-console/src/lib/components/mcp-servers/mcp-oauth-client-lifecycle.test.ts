import { describe, expect, it } from "bun:test"
import {
  buildMcpOauthClientRemovalConfirmation,
  describeMcpOauthClientRegistration,
  describeMcpOauthClientRemovalOutcome,
  namesOfServersUsingMcpOauthClient,
  readMcpOauthClientRemovalResult,
} from "./mcp-oauth-client-lifecycle"
import type { McpOauthClientSummary } from "./mcp-server-types"

const ISSUER = "https://mcp.atlassian.com"

function client(overrides: Partial<McpOauthClientSummary> = {}): McpOauthClientSummary {
  return {
    id: "3f1d6f1a-1c6e-4a5c-9b3a-0f0d2b7c9a11",
    label: "Atlassian",
    issuer: ISSUER,
    registrationMode: "dcr",
    enabled: true,
    usable: true,
    registered: true,
    ...overrides,
  }
}

describe("describeMcpOauthClientRegistration", () => {
  it("reports nothing when the API did not say whether the application is registered", () => {
    const withoutFlag: McpOauthClientSummary = {
      id: "a",
      label: "Atlassian",
      issuer: ISSUER,
      registrationMode: "dcr",
      enabled: true,
      usable: true,
    }
    expect(describeMcpOauthClientRegistration(withoutFlag)).toBeNull()
  })

  it("treats an unregistered application as deferred rather than as a failure", () => {
    const status = describeMcpOauthClientRegistration(client({ registered: false }))
    expect(status?.state).toBe("deferred")
    expect(status?.badgeClass).toBe("badge badge-blue")
    expect(status?.label).toBe("Not yet registered")
  })

  it("leads with nobody being blocked, then says when the registration happens", () => {
    const status = describeMcpOauthClientRegistration(client({ registered: false }))
    expect(status?.detail).toStartWith("Nobody is blocked.")
    expect(status?.detail).toContain("The gateway will register an application the first time someone signs in")
  })

  it("says how to have the console register a deferred application properly", () => {
    const status = describeMcpOauthClientRegistration(client({ registered: false }))
    expect(status?.detail).toContain("save this server again once the provider is reachable")
  })

  it("marks an application the provider issued as registered", () => {
    const status = describeMcpOauthClientRegistration(client({ registrationMode: "dcr", registered: true }))
    expect(status?.state).toBe("registered")
    expect(status?.badgeClass).toBe("badge badge-green")
    expect(status?.label).toBe("Registered")
    expect(status?.detail).toContain("provider issued this application's client ID")
    expect(status?.detail).toContain("asks the provider to delete")
  })

  it("distinguishes an application the admin created at the provider", () => {
    const status = describeMcpOauthClientRegistration(client({ registrationMode: "pre_registered", registered: true }))
    expect(status?.state).toBe("registered")
    expect(status?.label).toBe("Created at the provider")
    expect(status?.detail).toContain("client ID you entered")
    expect(status?.detail).toContain("in place")
  })

  it("distinguishes an application identified by a hosted metadata document", () => {
    const status = describeMcpOauthClientRegistration(client({ registrationMode: "cimd", registered: true }))
    expect(status?.state).toBe("registered")
    expect(status?.label).toBe("Metadata document")
    expect(status?.detail).toContain("hosted metadata document")
    expect(status?.detail).toContain("nothing to reclaim at the provider")
  })

  it("names no RFC mechanism in any state an administrator reads", () => {
    for (const registrationMode of ["dcr", "cimd", "pre_registered"] as const) {
      for (const registered of [true, false]) {
        const status = describeMcpOauthClientRegistration(client({ registrationMode, registered }))
        for (const line of [status?.label ?? "", status?.detail ?? ""]) {
          expect(line).not.toContain("Dynamic client registration")
          expect(line).not.toContain("dynamic client registration")
          expect(line).not.toContain("Client ID metadata document")
          expect(line).not.toContain("by hand")
        }
      }
    }
  })

  it("keeps a deferred application deferred whatever registration mode it carries", () => {
    for (const registrationMode of ["dcr", "cimd", "pre_registered"] as const) {
      expect(describeMcpOauthClientRegistration(client({ registrationMode, registered: false }))?.state).toBe(
        "deferred",
      )
    }
  })
})

describe("buildMcpOauthClientRemovalConfirmation", () => {
  it("names the application and says the provider registration goes too", () => {
    const confirmation = buildMcpOauthClientRemovalConfirmation(client())
    expect(confirmation.message).toContain("Atlassian")
    expect(confirmation.message).toContain(ISSUER)
    expect(confirmation.message).toContain("delete the client registration")
    expect(confirmation.confirmLabel).toBe("Remove application")
    expect(confirmation.variant).toBe("danger")
  })

  it("says people who have authorised will have to authorise again", () => {
    const confirmation = buildMcpOauthClientRemovalConfirmation(client())
    expect(confirmation.message).toContain("authorise again")
  })

  it("does not promise an upstream removal for an application that was never registered", () => {
    const confirmation = buildMcpOauthClientRemovalConfirmation(client({ registered: false }))
    expect(confirmation.message).not.toContain("delete the client registration")
    expect(confirmation.message).toContain("Nothing was registered")
  })

  it("says a hand-registered application is left standing at the provider", () => {
    const confirmation = buildMcpOauthClientRemovalConfirmation(
      client({ registrationMode: "pre_registered", label: "Salesforce" }),
    )
    expect(confirmation.message).toContain("Salesforce")
    expect(confirmation.message).toContain("stays in place")
    expect(confirmation.message).not.toContain("delete the client registration")
  })

  it("says a metadata-document application leaves the document where it is", () => {
    const confirmation = buildMcpOauthClientRemovalConfirmation(client({ registrationMode: "cimd" }))
    expect(confirmation.message).toContain("metadata document")
    expect(confirmation.message).not.toContain("delete the client registration")
  })
})

describe("readMcpOauthClientRemovalResult", () => {
  it("reads the upstream outcome the API reported", () => {
    const result = readMcpOauthClientRemovalResult(200, {
      data: { upstreamDeregistration: "succeeded" },
    })
    expect(result).toEqual({ status: "removed", upstreamDeregistration: "succeeded", upstreamFailure: null })
  })

  it("carries the upstream failure reason through", () => {
    const result = readMcpOauthClientRemovalResult(200, {
      data: { upstreamDeregistration: "failed", upstreamDeregistrationFailure: "refused" },
    })
    expect(result).toEqual({ status: "removed", upstreamDeregistration: "failed", upstreamFailure: "refused" })
  })

  it("falls back to not attempted when the API reported no upstream outcome", () => {
    const result = readMcpOauthClientRemovalResult(200, { data: {} })
    expect(result).toEqual({ status: "removed", upstreamDeregistration: "not_attempted", upstreamFailure: null })
  })

  it("rejects an upstream outcome it does not recognise rather than echoing it", () => {
    const result = readMcpOauthClientRemovalResult(200, { data: { upstreamDeregistration: "kind-of" } })
    expect(result).toEqual({ status: "removed", upstreamDeregistration: "not_attempted", upstreamFailure: null })
  })

  it("recognises the in-use refusal by its code", () => {
    const result = readMcpOauthClientRemovalResult(409, {
      error: {
        code: "mcp_oauth_client_in_use",
        message: "1 MCP server still authorises against this OAuth application",
        status: 409,
      },
    })
    expect(result).toEqual({
      status: "in_use",
      message: "1 MCP server still authorises against this OAuth application",
    })
  })

  it("still treats a 409 with a generic code as the in-use refusal", () => {
    const result = readMcpOauthClientRemovalResult(409, {
      error: { code: "conflict", message: "still in use", status: 409 },
    })
    expect(result).toEqual({ status: "in_use", message: "still in use" })
  })

  it("reports any other refusal as a failure carrying the API message", () => {
    expect(
      readMcpOauthClientRemovalResult(404, {
        error: { code: "not_found", message: "OAuth application not found", status: 404 },
      }),
    ).toEqual({
      status: "failed",
      message: "OAuth application not found",
    })
    expect(readMcpOauthClientRemovalResult(404, { error: "OAuth application not found" })).toEqual({
      status: "failed",
      message: null,
    })
  })

  it("never surfaces a non-string body field as a message", () => {
    expect(readMcpOauthClientRemovalResult(500, { error: { nested: true } })).toEqual({
      status: "failed",
      message: null,
    })
    expect(readMcpOauthClientRemovalResult(500, null)).toEqual({ status: "failed", message: null })
  })
})

describe("describeMcpOauthClientRemovalOutcome", () => {
  it("confirms both halves when the provider deleted the registration", () => {
    const outcome = describeMcpOauthClientRemovalOutcome(
      { status: "removed", upstreamDeregistration: "succeeded", upstreamFailure: null },
      [],
    )
    expect(outcome.tone).toBe("success")
    expect(outcome.removed).toBe(true)
    expect(outcome.message).toContain("provider deleted")
  })

  it("says plainly that there was nothing upstream to reclaim", () => {
    const outcome = describeMcpOauthClientRemovalOutcome(
      { status: "removed", upstreamDeregistration: "not_attempted", upstreamFailure: null },
      [],
    )
    expect(outcome.tone).toBe("success")
    expect(outcome.removed).toBe(true)
    expect(outcome.message).toContain("no client registration at the provider")
  })

  it("tells the admin an orphan is left at the provider when the upstream removal failed", () => {
    const outcome = describeMcpOauthClientRemovalOutcome(
      { status: "removed", upstreamDeregistration: "failed", upstreamFailure: "refused" },
      [],
    )
    expect(outcome.tone).toBe("warning")
    expect(outcome.removed).toBe(true)
    expect(outcome.message).toContain("still holds")
    expect(outcome.message).toContain("provider refused the request")
    expect(outcome.message).toContain("Delete it in the provider's own console")
  })

  it("names each upstream failure reason it is given", () => {
    const reasons: Record<string, string> = {
      blocked_target: "not a permitted public HTTPS address",
      unreachable: "could not be reached",
      unreadable: "could not be read",
    }
    for (const [failure, expected] of Object.entries(reasons)) {
      const outcome = describeMcpOauthClientRemovalOutcome(
        {
          status: "removed",
          upstreamDeregistration: "failed",
          upstreamFailure: failure as "blocked_target" | "unreachable" | "unreadable",
        },
        [],
      )
      expect(outcome.message).toContain(expected)
    }
  })

  it("still warns about the orphan when the failure reason is missing", () => {
    const outcome = describeMcpOauthClientRemovalOutcome(
      { status: "removed", upstreamDeregistration: "failed", upstreamFailure: null },
      [],
    )
    expect(outcome.tone).toBe("warning")
    expect(outcome.message).toContain("still holds")
  })

  it("names the one server that still holds the application", () => {
    const outcome = describeMcpOauthClientRemovalOutcome({ status: "in_use", message: "1 MCP server still…" }, ["jira"])
    expect(outcome.tone).toBe("error")
    expect(outcome.removed).toBe(false)
    expect(outcome.message).toContain("jira still authorises")
    expect(outcome.message).toContain("Change its authentication")
  })

  it("names every server that still holds the application", () => {
    const outcome = describeMcpOauthClientRemovalOutcome({ status: "in_use", message: null }, [
      "jira",
      "confluence",
      "bitbucket",
    ])
    expect(outcome.message).toContain("jira, confluence and bitbucket still authorise")
    expect(outcome.message).toContain("Change their authentication")
  })

  it("falls back to the API's own refusal when no server name is to hand", () => {
    const outcome = describeMcpOauthClientRemovalOutcome(
      { status: "in_use", message: "2 MCP servers still authorise against this OAuth application" },
      [],
    )
    expect(outcome.tone).toBe("error")
    expect(outcome.removed).toBe(false)
    expect(outcome.message).toContain("2 MCP servers still authorise")
  })

  it("says plainly that a server still uses it when neither names nor a message are to hand", () => {
    const outcome = describeMcpOauthClientRemovalOutcome({ status: "in_use", message: null }, [])
    expect(outcome.tone).toBe("error")
    expect(outcome.removed).toBe(false)
    expect(outcome.message).toContain("An MCP server still authorises")
  })

  it("reports a plain failure without claiming the application was removed", () => {
    const outcome = describeMcpOauthClientRemovalOutcome(
      { status: "failed", message: "OAuth application not found" },
      [],
    )
    expect(outcome.tone).toBe("error")
    expect(outcome.removed).toBe(false)
    expect(outcome.message).toBe("OAuth application not found")
  })

  it("has a message of its own when the API gave none", () => {
    const outcome = describeMcpOauthClientRemovalOutcome({ status: "failed", message: null }, [])
    expect(outcome.message).toBe("The OAuth application could not be removed.")
  })
})

describe("namesOfServersUsingMcpOauthClient", () => {
  const links = [
    { name: "jira", oauthClientId: "client-1" },
    { name: "github", oauthClientId: null },
    { name: "confluence", oauthClientId: "client-1" },
    { name: "slack", oauthClientId: "client-2" },
  ]

  it("names only the servers linked to that application", () => {
    expect(namesOfServersUsingMcpOauthClient(links, "client-1")).toEqual(["jira", "confluence"])
  })

  it("names nothing when no application is selected", () => {
    expect(namesOfServersUsingMcpOauthClient(links, null)).toEqual([])
  })

  it("does not match servers that carry no application", () => {
    expect(namesOfServersUsingMcpOauthClient(links, "")).toEqual([])
  })

  it("leaves the caller's list untouched", () => {
    const snapshot = structuredClone(links)
    namesOfServersUsingMcpOauthClient(links, "client-1")
    expect(links).toEqual(snapshot)
  })
})
