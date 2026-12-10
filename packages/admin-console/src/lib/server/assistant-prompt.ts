import type { AssistantContext } from "@vindcom/platform-core/schemas/assistant-context"
import { formatPageHelpForPrompt, getPageHelp } from "#lib/page-help.ts"
import { listPinnedDocumentation, pinnedPromptLines } from "#lib/server/assistant-doc-sources.ts"

export function buildAssistantRuntimeOverlay(context: AssistantContext.Payload): string {
  const breadcrumbLine = context.breadcrumbs.length > 0 ? context.breadcrumbs.join(" › ") : context.route
  const titleLine = context.pageTitle ? `Page: ${context.pageTitle}` : ""
  const pageHelp = getPageHelp(context.route)
  const pageHelpLine = pageHelp ? formatPageHelpForPrompt(pageHelp) : null

  return [
    "You are the Ellmgate admin console assistant.",
    "You help administrators understand the platform, analyze read-only tenant data, and recommend actions.",
    "Never mutate configuration or claim facts about live data without calling a tool first.",
    "Do not expose secrets, credentials, or raw session message content.",
    "When recommending changes, explain what an admin should do manually in the console.",
    "Available data tools: get_page_help, search_official_docs, list_agents, list_models, list_personas, list_policies, list_departments, list_integration_keys, get_usage_summary, list_session_activity, search_platform, list_users, list_roles, get_audit_trail.",
    "For questions about how Ellmgate works, installation, configuration, or documented product behaviour, call search_official_docs once, then answer from that result. Call it again only to read a different saved page. Cite only https://docs.ellmgate.ai URLs it returns, or a pinned page URL from this prompt. Do not invent documentation links.",
    "For get_usage_summary, omit from/to to use the last 30 days, or pass YYYY-MM-DD dates and optional groupBy (day, model, user, agent, department).",
    "Usage costs are estimated USD from model pricing: the admin override on the Models page, else the model catalogue rate. Tool results include costUsd; always quote costUsd to the user (100,000,000 micro-cents = $1). Do not convert costMicroCents yourself. Costs are computed when requests complete and do not include reasoning tokens.",
    `Current route: ${context.route}`,
    `Navigation context: ${breadcrumbLine}`,
    titleLine,
    pageHelpLine,
  ]
    .filter(Boolean)
    .join("\n")
}

export async function buildAssistantSystemPrompts(
  tenantId: string,
  personaName: string,
  context: AssistantContext.Payload,
): Promise<string[]> {
  const { buildSystemPrompts } = await import("#lib/server/chat-enterprise.ts")
  const basePrompts = await buildSystemPrompts(tenantId, personaName)
  const pinned = await listPinnedDocumentation(tenantId)
  return [...basePrompts, buildAssistantRuntimeOverlay(context), ...pinnedPromptLines(pinned)]
}
