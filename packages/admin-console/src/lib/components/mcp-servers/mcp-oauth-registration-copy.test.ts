import { describe, expect, it } from "bun:test"
import {
  MCP_OAUTH_APPLICATION_HELP,
  describeMcpOauthAutomaticRegistration,
  summariseMcpOauthRegistration,
} from "./mcp-oauth-registration-copy"
import type { McpOauthRegistrationPreview } from "./mcp-server-types"

const ISSUER = "https://mcp.atlassian.com"

function preview(overrides: Partial<McpOauthRegistrationPreview> = {}): McpOauthRegistrationPreview {
  return { issuer: ISSUER, approach: "dcr", registrationMode: "dcr", message: null, ...overrides }
}

describe("MCP_OAUTH_APPLICATION_HELP", () => {
  it("says whose account is used and who holds the tokens, without naming a mechanism", () => {
    expect(MCP_OAUTH_APPLICATION_HELP).toBe(
      "Each person signs in with their own account. The gateway holds their tokens; this console never sees them.",
    )
  })
})

describe("summariseMcpOauthRegistration", () => {
  it("names the button to press before anything has been discovered", () => {
    const summary = summariseMcpOauthRegistration(null)
    expect(summary.tone).toBe("pending")
    expect(summary.manualRegistrationNeeded).toBe(false)
    expect(summary.headline).toBe("Run Test connection to see how this provider handles sign-in")
  })

  it("carries no second sentence before anything has been discovered", () => {
    expect(summariseMcpOauthRegistration(null).detail).toBeNull()
  })

  it("summarises only what the provider offers, so a linked application is the state row's business", () => {
    for (const approach of ["dcr", "cimd", "pre_registered", "manual_required", "pkce_unsupported"] as const) {
      const summary = summariseMcpOauthRegistration(preview({ approach, registrationMode: null }))
      expect(summary.headline).not.toContain("Linked to")
    }
  })

  it("says Ellmgate can set the application up itself instead of naming the RFC mechanism", () => {
    const summary = summariseMcpOauthRegistration(preview())
    expect(summary.tone).toBe("ready")
    expect(summary.headline).toBe("Ellmgate can set this up automatically")
    expect(summary.headline).not.toContain("Dynamic client registration")
    expect(summary.detail).toBeNull()
  })

  it("says what a metadata document does rather than naming the specification term", () => {
    const summary = summariseMcpOauthRegistration(preview({ approach: "cimd", registrationMode: "cimd" }))
    expect(summary.tone).toBe("ready")
    expect(summary.headline).toBe("The provider will identify Ellmgate by its metadata document")
    expect(summary.headline).not.toContain("Client ID metadata document")
  })

  it("says an application is already set up when one exists for the issuer", () => {
    const summary = summariseMcpOauthRegistration(
      preview({ approach: "pre_registered", registrationMode: "pre_registered" }),
    )
    expect(summary.tone).toBe("ready")
    expect(summary.headline).toBe("An application is already set up for this provider")
  })

  it("asks the admin for an application of their own only when nothing else is on offer", () => {
    const summary = summariseMcpOauthRegistration(
      preview({ approach: "manual_required", registrationMode: null, message: null }),
    )
    expect(summary.tone).toBe("action_required")
    expect(summary.manualRegistrationNeeded).toBe(true)
    expect(summary.headline).toBe("This provider needs an application you create yourself")
    expect(summary.detail).toBe(
      "It does not offer to register applications automatically, so create one in the provider's own settings and add it below.",
    )
  })

  it("says what to do next in plain words even when the API sent specification jargon", () => {
    const summary = summariseMcpOauthRegistration(
      preview({
        approach: "manual_required",
        registrationMode: null,
        message: "no registration_endpoint and no client_id_metadata_document_supported",
      }),
    )
    expect(summary.detail).not.toContain("registration_endpoint")
    expect(summary.detail).toContain("provider's own settings")
  })

  it("keeps an unusable authorisation server on screen even once an application is linked", () => {
    const unusable = summariseMcpOauthRegistration(
      preview({ approach: "pkce_unsupported", registrationMode: null, message: null }),
    )
    expect(unusable.authorisationServerUnusable).toBe(true)
    for (const approach of ["dcr", "cimd", "pre_registered", "manual_required"] as const) {
      const summary = summariseMcpOauthRegistration(preview({ approach, registrationMode: null }))
      expect(summary.authorisationServerUnusable).toBe(false)
    }
    expect(summariseMcpOauthRegistration(null).authorisationServerUnusable).toBe(false)
  })

  it("does not offer manual registration when the refusal is the missing PKCE support", () => {
    const summary = summariseMcpOauthRegistration(
      preview({ approach: "pkce_unsupported", registrationMode: null, message: "code_challenge_methods_supported" }),
    )
    expect(summary.tone).toBe("action_required")
    expect(summary.manualRegistrationNeeded).toBe(false)
    expect(summary.headline).toBe("This authorisation server cannot be used")
    expect(summary.detail).toBe(
      "It does not advertise a PKCE code challenge method, so no application registered against it could complete a sign-in.",
    )
    expect(summary.detail).not.toContain("code_challenge_methods_supported")
  })

  it("never prints a null issuer into any line when discovery found none", () => {
    for (const approach of ["dcr", "cimd", "pre_registered", "manual_required", "pkce_unsupported"] as const) {
      const summary = summariseMcpOauthRegistration(
        preview({ issuer: null, approach, registrationMode: null, message: null }),
      )
      for (const line of [summary.headline, summary.detail ?? ""]) {
        expect(line).not.toContain("null")
        expect(line).not.toContain("undefined")
      }
    }
  })
})

describe("describeMcpOauthAutomaticRegistration", () => {
  it("says Ellmgate registers the application itself when nothing has been discovered yet", () => {
    expect(describeMcpOauthAutomaticRegistration(null)).toBe(
      "Ellmgate registers an application with the provider itself, so there is nothing to paste in. Most providers support this.",
    )
  })

  it("says the same when the provider takes a registration request", () => {
    expect(describeMcpOauthAutomaticRegistration(preview())).toContain("registers an application with the provider")
  })

  it("does not claim a registration happens when the provider reads a metadata document", () => {
    const note = describeMcpOauthAutomaticRegistration(preview({ approach: "cimd", registrationMode: "cimd" }))
    expect(note).not.toContain("registers an application")
    expect(note).toContain("metadata document")
    expect(note).toContain("nothing to paste in")
  })

  it("does not claim a registration happens when an application already exists for the issuer", () => {
    const note = describeMcpOauthAutomaticRegistration(
      preview({ approach: "pre_registered", registrationMode: "pre_registered" }),
    )
    expect(note).not.toContain("registers an application")
    expect(note).toContain("links this server")
    expect(note).toContain("nothing to paste in")
  })

  it("never mentions an issuer, which the panel already prints on its own line", () => {
    for (const approach of ["dcr", "cimd", "pre_registered"] as const) {
      expect(describeMcpOauthAutomaticRegistration(preview({ approach, registrationMode: approach }))).not.toContain(
        ISSUER,
      )
    }
  })
})

describe("summariseMcpOauthRegistration — the reason, and the provider's own guide", () => {
  const GUIDE = "https://docs.github.com/apps/creating-github-apps/registering-a-github-app/registering-a-github-app"

  function manual(overrides: Partial<McpOauthRegistrationPreview> = {}): McpOauthRegistrationPreview {
    return preview({ approach: "manual_required", registrationMode: null, message: null, ...overrides })
  }

  it("says why the admin has to make one, not just that they have to", () => {
    const summary = summariseMcpOauthRegistration(manual())
    expect(summary.detail).toBe(
      "It does not offer to register applications automatically, so create one in the provider's own settings and add it below.",
    )
  })

  it("gives the reason in the admin's terms, never the specification's", () => {
    const detail = summariseMcpOauthRegistration(manual()).detail ?? ""
    expect(detail).toContain("does not offer to register applications automatically")
    for (const jargon of [
      "RFC",
      "7591",
      "dynamic client registration",
      "Dynamic client registration",
      "CIMD",
      "client ID metadata document",
      "client_id_metadata_document_supported",
      "registration_endpoint",
    ]) {
      expect(detail).not.toContain(jargon)
    }
  })

  it("offers the provider's guide as a labelled link, never the bare URL as prose", () => {
    const summary = summariseMcpOauthRegistration(manual({ providerDocumentationUrl: GUIDE }))
    expect(summary.providerGuide).toEqual({ href: GUIDE, label: "Read the provider's guide" })
    expect(summary.detail).not.toContain(GUIDE)
    expect(summary.headline).not.toContain(GUIDE)
  })

  it("offers no link when the provider advertised no guide", () => {
    expect(summariseMcpOauthRegistration(manual()).providerGuide).toBeNull()
    expect(summariseMcpOauthRegistration(null).providerGuide).toBeNull()
  })

  it("refuses a javascript: URL, a data: URL and a value that is no URL at all", () => {
    for (const providerDocumentationUrl of [
      "javascript:alert(document.domain)",
      "data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==",
      "not a url at all",
      "http://docs.example.com/guide",
      "",
      "   ",
    ]) {
      const summary = summariseMcpOauthRegistration(manual({ providerDocumentationUrl }))
      expect(summary.providerGuide).toBeNull()
      expect(summary.detail ?? "").not.toContain(providerDocumentationUrl.trim() || "\u0000")
    }
  })

  it("offers no guide on any other state, so one dead end does not sprout a link on all five", () => {
    for (const approach of ["dcr", "cimd", "pre_registered", "pkce_unsupported"] as const) {
      const summary = summariseMcpOauthRegistration(
        preview({ approach, registrationMode: null, providerDocumentationUrl: GUIDE }),
      )
      expect(summary.providerGuide).toBeNull()
    }
  })
})
