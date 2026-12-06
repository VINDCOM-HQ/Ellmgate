import { describe, expect, it } from "bun:test"
import {
  MCP_OAUTH_AUTOMATIC_CHOICE,
  MCP_OAUTH_MANUAL_CHOICE,
  buildMcpOauthApplicationOptions,
  resolveMcpOauthApplicationChoice,
  selectedMcpOauthApplicationValue,
} from "./mcp-oauth-application-choice"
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
    ...overrides,
  }
}

describe("buildMcpOauthApplicationOptions", () => {
  it("offers automatically creating one first, so the default needs no decision", () => {
    const options = buildMcpOauthApplicationOptions([])
    expect(options[0]?.value).toBe(MCP_OAUTH_AUTOMATIC_CHOICE)
    expect(options[0]?.label).toBe("Create one automatically")
  })

  it("offers entering one created at the provider last, in place of a button of its own", () => {
    const options = buildMcpOauthApplicationOptions([client()])
    expect(options[options.length - 1]?.value).toBe(MCP_OAUTH_MANUAL_CHOICE)
    expect(options[options.length - 1]?.label).toBe("Enter one I created at the provider...")
  })

  it("names every usable application by its own name and issuer", () => {
    const options = buildMcpOauthApplicationOptions([client({ id: "a", label: "Atlassian Cloud" })])
    expect(options[1]).toEqual({ value: "a", label: `Atlassian Cloud — ${ISSUER}` })
  })

  it("asks one question, so no option is an action rather than an application", () => {
    const options = buildMcpOauthApplicationOptions([client({ id: "a" })])
    for (const option of options) {
      expect(option.label).not.toContain("on save")
      expect(option.label).not.toContain("by hand")
    }
  })

  it("leaves out applications the API reported as unusable", () => {
    const options = buildMcpOauthApplicationOptions([
      client({ id: "a", label: "Usable" }),
      client({ id: "b", label: "Disabled", usable: false }),
    ])
    expect(options.map((option) => option.value)).toEqual([MCP_OAUTH_AUTOMATIC_CHOICE, "a", MCP_OAUTH_MANUAL_CHOICE])
  })

  it("keeps the order the API listed the applications in", () => {
    const options = buildMcpOauthApplicationOptions([
      client({ id: "a", label: "First" }),
      client({ id: "b", label: "Second" }),
    ])
    expect(options.map((option) => option.value)).toEqual([
      MCP_OAUTH_AUTOMATIC_CHOICE,
      "a",
      "b",
      MCP_OAUTH_MANUAL_CHOICE,
    ])
  })

  it("leaves the caller's list untouched", () => {
    const clients = [client({ id: "a" }), client({ id: "b", usable: false })]
    const snapshot = structuredClone(clients)
    buildMcpOauthApplicationOptions(clients)
    expect(clients).toEqual(snapshot)
  })
})

describe("resolveMcpOauthApplicationChoice", () => {
  it("reads the automatic choice as no application and no manual entry", () => {
    expect(resolveMcpOauthApplicationChoice(MCP_OAUTH_AUTOMATIC_CHOICE)).toEqual({
      oauthClientId: null,
      manualEntry: false,
    })
  })

  it("reads a listed application as that application", () => {
    expect(resolveMcpOauthApplicationChoice("client-1")).toEqual({ oauthClientId: "client-1", manualEntry: false })
  })

  it("reads the manual choice as manual entry, never as an application", () => {
    expect(resolveMcpOauthApplicationChoice(MCP_OAUTH_MANUAL_CHOICE)).toEqual({
      oauthClientId: null,
      manualEntry: true,
    })
  })

  it("never yields the manual sentinel as an application for any option the select can offer", () => {
    const options = buildMcpOauthApplicationOptions([client({ id: "a" }), client({ id: "b" })])
    for (const option of options) {
      expect(resolveMcpOauthApplicationChoice(option.value).oauthClientId).not.toBe(MCP_OAUTH_MANUAL_CHOICE)
    }
  })

  it("never yields the manual sentinel as an application for any value at all", () => {
    for (const value of [MCP_OAUTH_MANUAL_CHOICE, ` ${MCP_OAUTH_MANUAL_CHOICE} `, MCP_OAUTH_MANUAL_CHOICE.trim()]) {
      expect(resolveMcpOauthApplicationChoice(value).oauthClientId).toBeNull()
      expect(resolveMcpOauthApplicationChoice(value).manualEntry).toBe(true)
    }
  })

  it("treats a blank or whitespace value as no application", () => {
    for (const value of ["", " ", "\t"]) {
      expect(resolveMcpOauthApplicationChoice(value)).toEqual({ oauthClientId: null, manualEntry: false })
    }
  })

  it("carries no whitespace into the application id it reports", () => {
    expect(resolveMcpOauthApplicationChoice(" client-1 ").oauthClientId).toBe("client-1")
  })
})

describe("selectedMcpOauthApplicationValue", () => {
  it("shows the automatic choice when nothing is selected", () => {
    expect(selectedMcpOauthApplicationValue(null, false)).toBe(MCP_OAUTH_AUTOMATIC_CHOICE)
  })

  it("shows the manual choice while the manual fields are open", () => {
    expect(selectedMcpOauthApplicationValue(null, true)).toBe(MCP_OAUTH_MANUAL_CHOICE)
  })

  it("shows the linked application ahead of the manual fields", () => {
    expect(selectedMcpOauthApplicationValue("client-1", true)).toBe("client-1")
    expect(selectedMcpOauthApplicationValue("client-1", false)).toBe("client-1")
  })
})
