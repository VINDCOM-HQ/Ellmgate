import { describe, expect, it } from "bun:test"
import { GLOBAL_ADMINISTRATOR_PERMISSIONS } from "#lib/built-in-roles.ts"
import { ROLE_DIRECTORY_PERMISSIONS, USER_DIRECTORY_PERMISSIONS } from "#lib/access-permissions.ts"
import { z } from "zod"
import { getPageHelp, listPageHelpRoutes } from "#lib/page-help.ts"
import { buildAssistantRuntimeOverlay } from "#lib/server/assistant-prompt.ts"

const assistantContextSchema = z.object({
  route: z.string().min(1).max(512),
  breadcrumbs: z.array(z.string().max(128)).max(16),
  pageTitle: z.string().max(256).optional(),
})

const assistantMessageBody = z.object({
  parts: z
    .array(
      z.object({
        type: z.string().max(32),
        text: z.string().max(100_000).optional(),
      }),
    )
    .max(64)
    .default([]),
  context: assistantContextSchema,
})

describe("assistant page help", () => {
  it("returns dashboard help for root route", () => {
    const entry = getPageHelp("/")
    expect(entry?.title).toBe("Dashboard")
  })

  it("returns nested route help by prefix", () => {
    const entry = getPageHelp("/observability/sessions/abc")
    expect(entry?.title).toBe("Session Activity")
  })

  it("lists known help routes", () => {
    expect(listPageHelpRoutes().length).toBeGreaterThan(5)
  })
})

describe("assistant prompt overlay", () => {
  it("includes route and breadcrumbs", () => {
    const overlay = buildAssistantRuntimeOverlay({
      route: "/usage",
      breadcrumbs: ["Operations", "Usage"],
      pageTitle: "Usage",
    })
    expect(overlay).toContain("/usage")
    expect(overlay).toContain("Operations › Usage")
    expect(overlay).toContain("read-only")
    expect(overlay).toContain("Page help (Usage):")
  })

  it("includes page help for known routes", () => {
    const overlay = buildAssistantRuntimeOverlay({
      route: "/personas",
      breadcrumbs: ["Configuration", "Personas"],
    })
    expect(overlay).toContain("Page help (Personas):")
    expect(overlay).toContain("list_personas")
    expect(overlay).toContain("search_official_docs")
    expect(overlay).toContain("https://docs.ellmgate.ai")
    expect(overlay).toContain("get_usage_summary")
    expect(overlay).toContain("last 30 days")
  })
})

describe("assistant message body validation", () => {
  it("accepts valid payload with context", () => {
    const result = assistantMessageBody.safeParse({
      parts: [{ type: "text", text: "Summarize fleet health" }],
      context: {
        route: "/agents",
        breadcrumbs: ["Operations", "Agent Fleet"],
      },
    })
    expect(result.success).toBe(true)
  })

  it("rejects missing context", () => {
    const result = assistantMessageBody.safeParse({
      parts: [{ type: "text", text: "hello" }],
    })
    expect(result.success).toBe(false)
  })
})

describe("assistant tools permissions", () => {
  function canUseTool(flags: Record<string, boolean>, toolName: string): boolean {
    switch (toolName) {
      case "get_page_help":
      case "search_official_docs":
      case "list_models":
      case "list_personas":
      case "list_policies":
      case "list_departments":
        return true
      case "list_session_activity":
        return flags.view_observability_dashboards === true || flags.view_all_usage === true
      case "list_agents":
        return flags.view_fleet === true || flags.view_all_usage === true
      case "list_integration_keys":
        return flags.manage_ai === true || flags.view_configuration === true
      case "get_usage_summary":
        return (
          flags.view_all_usage === true || flags.view_department_usage === true || flags.manage_departments === true
        )
      case "search_platform":
        return flags.view_observability_dashboards === true || flags.view_operational_logs === true
      case "list_users":
        return USER_DIRECTORY_PERMISSIONS.some((key) => flags[key] === true)
      case "list_roles":
        return ROLE_DIRECTORY_PERMISSIONS.some((key) => flags[key] === true)
      case "get_audit_trail":
        return flags.view_audit_trail === true
      default:
        return false
    }
  }

  it("allows page help without elevated permissions", () => {
    expect(canUseTool({}, "get_page_help")).toBe(true)
    expect(canUseTool({}, "search_official_docs")).toBe(true)
  })

  it("denies audit trail without view_audit_trail", () => {
    expect(canUseTool({}, "get_audit_trail")).toBe(false)
    expect(canUseTool({ ...GLOBAL_ADMINISTRATOR_PERMISSIONS }, "get_audit_trail")).toBe(true)
  })

  it("allows personas and departments without elevated permissions", () => {
    expect(canUseTool({}, "list_personas")).toBe(true)
    expect(canUseTool({}, "list_departments")).toBe(true)
  })

  it("restricts integration keys to AI configuration managers and readers", () => {
    expect(canUseTool({}, "list_integration_keys")).toBe(false)
    expect(canUseTool({ ...GLOBAL_ADMINISTRATOR_PERMISSIONS }, "list_integration_keys")).toBe(true)
  })
})
