import { readMcpProviderDocumentationUrl } from "#lib/mcp-provider-documentation.ts"
import type { McpOauthRegistrationPreview } from "./mcp-server-types"

export type McpOauthRegistrationTone = "pending" | "ready" | "action_required"

export interface McpOauthProviderGuide {
  readonly href: string
  readonly label: string
}

export interface McpOauthRegistrationSummary {
  readonly tone: McpOauthRegistrationTone
  readonly headline: string
  readonly detail: string | null
  readonly manualRegistrationNeeded: boolean
  readonly authorisationServerUnusable: boolean
  readonly providerGuide: McpOauthProviderGuide | null
}

const PROVIDER_GUIDE_LABEL = "Read the provider's guide"

function providerGuideFor(preview: McpOauthRegistrationPreview): McpOauthProviderGuide | null {
  if (preview.approach !== "manual_required") return null
  const href = readMcpProviderDocumentationUrl(preview.providerDocumentationUrl)
  return href ? { href, label: PROVIDER_GUIDE_LABEL } : null
}

export const MCP_OAUTH_APPLICATION_HELP =
  "Each person signs in with their own account. The gateway holds their tokens; this console never sees them."

const AUTOMATIC_REGISTRATION_NOTES: Record<string, string> = {
  cimd: "Ellmgate identifies itself with its own hosted metadata document, so there is nothing to paste in.",
  pre_registered: "Saving links this server to that application, so there is nothing to paste in.",
}

const AUTOMATIC_REGISTRATION_NOTE =
  "Ellmgate registers an application with the provider itself, so there is nothing to paste in. Most providers support this."

const PENDING: McpOauthRegistrationSummary = {
  tone: "pending",
  headline: "Run Test connection to see how this provider handles sign-in",
  detail: null,
  manualRegistrationNeeded: false,
  authorisationServerUnusable: false,
  providerGuide: null,
}

export function describeMcpOauthAutomaticRegistration(preview: McpOauthRegistrationPreview | null): string {
  if (!preview) return AUTOMATIC_REGISTRATION_NOTE
  return AUTOMATIC_REGISTRATION_NOTES[preview.approach] ?? AUTOMATIC_REGISTRATION_NOTE
}

export function summariseMcpOauthRegistration(
  preview: McpOauthRegistrationPreview | null,
): McpOauthRegistrationSummary {
  if (!preview) return PENDING

  switch (preview.approach) {
    case "pre_registered":
      return {
        tone: "ready",
        headline: "An application is already set up for this provider",
        detail: null,
        manualRegistrationNeeded: false,
        authorisationServerUnusable: false,
        providerGuide: null,
      }
    case "cimd":
      return {
        tone: "ready",
        headline: "The provider will identify Ellmgate by its metadata document",
        detail: null,
        manualRegistrationNeeded: false,
        authorisationServerUnusable: false,
        providerGuide: null,
      }
    case "dcr":
      return {
        tone: "ready",
        headline: "Ellmgate can set this up automatically",
        detail: null,
        manualRegistrationNeeded: false,
        authorisationServerUnusable: false,
        providerGuide: null,
      }
    case "pkce_unsupported":
      return {
        tone: "action_required",
        headline: "This authorisation server cannot be used",
        detail:
          "It does not advertise a PKCE code challenge method, so no application registered against it could complete a sign-in.",
        manualRegistrationNeeded: false,
        authorisationServerUnusable: true,
        providerGuide: null,
      }
    default:
      return {
        tone: "action_required",
        headline: "This provider needs an application you create yourself",
        detail:
          "It does not offer to register applications automatically, so create one in the provider's own settings and add it below.",
        manualRegistrationNeeded: true,
        authorisationServerUnusable: false,
        providerGuide: providerGuideFor(preview),
      }
  }
}
