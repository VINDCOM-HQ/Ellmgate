export type McpGrantEffectChoice = "inherit" | "allow" | "deny"

export interface McpToolAnnotations {
  readonly readOnlyHint: boolean | null
  readonly destructiveHint: boolean | null
  readonly idempotentHint: boolean | null
  readonly openWorldHint: boolean | null
}

export interface McpToolEffectiveSeverity {
  readonly level: string
  readonly reason: string
}

export interface McpToolRow {
  readonly id: string
  readonly toolName: string
  readonly wireName: string
  readonly title: string | null
  readonly description: string | null
  readonly injectionSignals: readonly string[]
  readonly annotations: McpToolAnnotations
  readonly annotationTrust?: string
  readonly severity?: McpToolEffectiveSeverity
  readonly requiresUserInteraction: boolean
  readonly definitionHash: string
  readonly approvedDefinitionHash: string | null
  readonly previousDefinitionHash: string | null
  readonly driftKind: string | null
  readonly driftDetectedAt: string | null
  readonly shadowingSuspected: boolean
  readonly approvalState: string
  readonly removedAt: string | null
}

export interface McpGrantRow {
  readonly id: string
  readonly principalType: string
  readonly effect: string
  readonly enabled: boolean
}

export interface McpServerGrantRow extends McpGrantRow {
  readonly mcpServerId: string
  readonly pinnedCatalogueVersion: number
}

export interface McpToolGrantRow extends McpGrantRow {
  readonly mcpToolId: string
}

export interface McpToolDisplay {
  readonly label: string
  readonly badgeClass: string
  readonly title: string
}

export type McpToolOfferOutcome =
  | "offered"
  | "tool_denied"
  | "server_denied"
  | "no_tenant_grant"
  | "tool_blocked"
  | "awaiting_review"
  | "withdrawn"
  | "state_unrecognised"

export interface McpToolRowState {
  readonly outcome: McpToolOfferOutcome
  readonly offered: boolean
  readonly offer: McpToolDisplay
  readonly definition: McpToolDisplay | null
  readonly unsaved: McpToolDisplay | null
}

export interface McpToolAccessSummary {
  readonly offered: number
  readonly denied: number
  readonly awaitingReview: number
  readonly blocked: number
}

export interface McpAccessChoice {
  readonly value: McpGrantEffectChoice
  readonly label: string
}

export interface McpToolDescriptionView {
  readonly text: string
  readonly full: string
  readonly truncated: boolean
}

export type McpToolReviewDecision = "approved" | "blocked"

export interface McpToolReviewAction {
  readonly label: string
  readonly decision: McpToolReviewDecision
  readonly buttonClass: string
}

export const MCP_SERVER_ACCESS_CHOICES: readonly McpAccessChoice[] = [
  { value: "allow", label: "Everyone" },
  { value: "inherit", label: "Only a narrower grant" },
  { value: "deny", label: "No one" },
]

export const MCP_TOOL_ACCESS_CHOICES: readonly McpAccessChoice[] = [
  { value: "inherit", label: "Follows server" },
  { value: "allow", label: "Allow access" },
  { value: "deny", label: "Deny access" },
]

export const MCP_TOOL_DESCRIPTION_LIMIT = 220

export function mcpAccessChoiceBadgeClass(selected: McpGrantEffectChoice, choice: McpGrantEffectChoice): string {
  if (selected !== choice) return "badge-gray"
  return choice === "deny" ? "badge-red" : "badge-green"
}

const ACCEPT_DEFINITION: McpToolReviewAction = {
  label: "Accept definition",
  decision: "approved",
  buttonClass: "btn-ghost",
}

const UNBLOCK: McpToolReviewAction = { label: "Unblock tool", decision: "approved", buttonClass: "btn-ghost" }

const BLOCK: McpToolReviewAction = { label: "Block tool", decision: "blocked", buttonClass: "btn-ghost-destructive" }

export function describeMcpToolReviewActions(approvalState: string): readonly McpToolReviewAction[] {
  if (approvalState === "blocked") return [UNBLOCK]
  if (mcpToolNeedsReview(approvalState)) return [ACCEPT_DEFINITION, BLOCK]
  return [BLOCK]
}

export function describeMcpToolDescription(
  description: string | null | undefined,
  limit: number = MCP_TOOL_DESCRIPTION_LIMIT,
): McpToolDescriptionView | null {
  if (typeof description !== "string") return null
  const full = description.replace(/\s+/g, " ").trim()
  if (full.length === 0) return null
  if (full.length <= limit) return { text: full, full, truncated: false }
  const window = full.slice(0, limit)
  const lastBreak = window.lastIndexOf(" ")
  const head = (lastBreak > limit / 2 ? window.slice(0, lastBreak) : window).replace(/[\s.,;:]+$/, "")
  return { text: `${head}...`, full, truncated: true }
}

const TENANT_DEFAULT = "tenant_default"

const STATE_DISPLAY: Record<string, McpToolDisplay> = {
  approved: {
    label: "Definition accepted",
    badgeClass: "badge-gray",
    title:
      "The definition on record is the one an administrator accepted. It says nothing about who may call the tool: the access rule beside it decides that.",
  },
  drifted: {
    label: "Definition changed",
    badgeClass: "badge-amber",
    title:
      "The contract this tool asks the model to fill in has moved since it was accepted. It is withheld from every client until you accept the new definition.",
  },
  pending_description_review: {
    label: "Wording changed",
    badgeClass: "badge-amber",
    title: "The description or title moved. Read the new wording, then accept the definition or block the tool.",
  },
  pending: {
    label: "Never reviewed",
    badgeClass: "badge-amber",
    title: "This tool has no accepted definition on record, so it is withheld until you accept one.",
  },
  blocked: {
    label: "Tool blocked",
    badgeClass: "badge-red",
    title:
      "An administrator blocked this tool. It is withheld from every client whatever the access rules say, and a refresh will not undo it.",
  },
  withdrawn: {
    label: "Withdrawn",
    badgeClass: "badge-gray",
    title: "The server stopped offering this tool.",
  },
}

const UNKNOWN_STATE: McpToolDisplay = {
  label: "Unknown",
  badgeClass: "badge-gray",
  title: "This tool is in a review state the console does not recognise, so it is treated as withheld.",
}

const SEVERITY_LABELS: Readonly<Record<string, Pick<McpToolDisplay, "label" | "badgeClass">>> = {
  read: { label: "Read only", badgeClass: "badge-cyan" },
  unknown: { label: "Writes", badgeClass: "badge-amber" },
  destructive: { label: "Destructive", badgeClass: "badge-red" },
  forced: { label: "Always asks", badgeClass: "badge-red" },
}

const SEVERITY_REASONS: Readonly<Record<string, string>> = {
  admin_override: "An administrator set this risk level, so the server's hints are not consulted.",
  annotations_untrusted:
    "This server's annotations are not trusted, so its hints cannot lower the risk. Every tool counts as destructive unless an administrator sets a level.",
  annotation_read_only: "This server's annotations are trusted, and it marked this tool read only.",
  annotation_not_destructive:
    "This server's annotations are trusted, and it marked this tool as changing state but not destructive.",
  annotation_destructive:
    "This server's annotations are trusted, and it marked this tool destructive or sent no hint, which is read as destructive.",
}

const FALLBACK_SEVERITY: McpToolEffectiveSeverity = { level: "destructive", reason: "annotations_untrusted" }

export function describeMcpToolState(approvalState: string): McpToolDisplay {
  return STATE_DISPLAY[approvalState] ?? UNKNOWN_STATE
}

export function mcpToolApprovalPermitsOffer(approvalState: string): boolean {
  return approvalState === "approved"
}

export function mcpToolNeedsReview(approvalState: string): boolean {
  return approvalState === "drifted" || approvalState === "pending_description_review" || approvalState === "pending"
}

export function describeMcpAnnotationTrust(trust: string | undefined): string {
  if (trust === "trusted") {
    return "This server's annotations are trusted: its read only and destructive hints set each tool's risk unless an administrator sets a level."
  }
  return "This server's annotations are not trusted: its hints can never lower a tool's risk, so every tool counts as destructive unless an administrator sets a level."
}

export function describeMcpToolSeverity(severity: McpToolEffectiveSeverity | undefined): McpToolDisplay {
  const effective = severity && SEVERITY_LABELS[severity.level] ? severity : FALLBACK_SEVERITY
  const display = SEVERITY_LABELS[effective.level] ?? { label: "Destructive", badgeClass: "badge-red" }
  return {
    ...display,
    title: SEVERITY_REASONS[effective.reason] ?? SEVERITY_REASONS.annotations_untrusted ?? "",
  }
}

const OFFER_DISPLAY: Record<McpToolOfferOutcome, McpToolDisplay> = {
  offered: {
    label: "Offered",
    badgeClass: "badge-green",
    title: "Clients are offered this tool. Nothing recorded tenant-wide withholds it.",
  },
  tool_denied: {
    label: "Not offered · access denied",
    badgeClass: "badge-red",
    title:
      "The access rule on this row denies the tool tenant-wide. A deny beats every other grant, so no client is offered it, whatever its definition says.",
  },
  server_denied: {
    label: "Not offered · server denied",
    badgeClass: "badge-red",
    title: "The whole server is denied tenant-wide, so no client is offered any of its tools.",
  },
  no_tenant_grant: {
    label: "Not offered · no tenant grant",
    badgeClass: "badge-red",
    title:
      "Nothing tenant-wide offers this tool. Only a person, department, persona or integration key with a grant of its own reaches it.",
  },
  tool_blocked: {
    label: "Not offered · tool blocked",
    badgeClass: "badge-red",
    title:
      "An administrator blocked this tool, which withdraws it from every client whatever the access rules say. Unblock it to offer it again.",
  },
  awaiting_review: {
    label: "Not offered · awaiting review",
    badgeClass: "badge-amber",
    title: "This definition has not been accepted, so the tool is withheld from every client until it is reviewed.",
  },
  withdrawn: {
    label: "Not offered · withdrawn",
    badgeClass: "badge-gray",
    title: "The server stopped offering this tool, so there is nothing to offer a client.",
  },
  state_unrecognised: {
    label: "Not offered · state unknown",
    badgeClass: "badge-gray",
    title: "The console does not recognise this tool's review state, so it is treated as withheld.",
  },
}

const OFFER_RESTATES_DEFINITION: ReadonlySet<McpToolOfferOutcome> = new Set<McpToolOfferOutcome>([
  "tool_blocked",
  "withdrawn",
  "state_unrecognised",
])

export function resolveMcpToolOffer(input: {
  approvalState: string
  toolEffect: McpGrantEffectChoice
  serverEffect: McpGrantEffectChoice
}): McpToolOfferOutcome {
  if (input.toolEffect === "deny") return "tool_denied"
  if (input.serverEffect === "deny") return "server_denied"
  if (input.approvalState === "blocked") return "tool_blocked"
  if (mcpToolNeedsReview(input.approvalState)) return "awaiting_review"
  if (input.approvalState === "withdrawn") return "withdrawn"
  if (!mcpToolApprovalPermitsOffer(input.approvalState)) return "state_unrecognised"
  if (input.toolEffect === "allow") return "offered"
  return input.serverEffect === "allow" ? "offered" : "no_tenant_grant"
}

export function describeMcpToolOffer(outcome: McpToolOfferOutcome): McpToolDisplay {
  return OFFER_DISPLAY[outcome]
}

export function mcpToolAccessIsWithheld(input: {
  toolEffect: McpGrantEffectChoice
  serverEffect: McpGrantEffectChoice
}): boolean {
  if (input.toolEffect === "deny") return true
  if (input.serverEffect === "deny") return true
  if (input.toolEffect === "allow") return false
  return input.serverEffect !== "allow"
}

function describeUnsavedSelection(live: McpToolDisplay): McpToolDisplay {
  return {
    label: "Not saved yet",
    badgeClass: "badge-amber",
    title: `Save access has not been pressed, so this is not in force. Clients are still getting: ${live.label}.`,
  }
}

export function describeMcpToolRowState(input: {
  approvalState: string
  toolEffect: McpGrantEffectChoice
  serverEffect: McpGrantEffectChoice
  savedToolEffect: McpGrantEffectChoice
  savedServerEffect: McpGrantEffectChoice
}): McpToolRowState {
  const outcome = resolveMcpToolOffer({
    approvalState: input.approvalState,
    toolEffect: input.toolEffect,
    serverEffect: input.serverEffect,
  })
  const savedOutcome = resolveMcpToolOffer({
    approvalState: input.approvalState,
    toolEffect: input.savedToolEffect,
    serverEffect: input.savedServerEffect,
  })
  const moved = input.toolEffect !== input.savedToolEffect || outcome !== savedOutcome

  return {
    outcome,
    offered: outcome === "offered",
    offer: OFFER_DISPLAY[outcome],
    definition: OFFER_RESTATES_DEFINITION.has(outcome) ? null : describeMcpToolState(input.approvalState),
    unsaved: moved ? describeUnsavedSelection(OFFER_DISPLAY[savedOutcome]) : null,
  }
}

export function mcpAccessSelectionIsUnsaved(input: {
  serverEffect: McpGrantEffectChoice
  savedServerEffect: McpGrantEffectChoice
  toolEffects: Readonly<Record<string, McpGrantEffectChoice>>
  savedToolEffects: Readonly<Record<string, McpGrantEffectChoice>>
  liveToolIds: readonly string[]
}): boolean {
  if (input.serverEffect !== input.savedServerEffect) return true
  return input.liveToolIds.some(
    (toolId) => (input.toolEffects[toolId] ?? "inherit") !== (input.savedToolEffects[toolId] ?? "inherit"),
  )
}

function isTenantDefault(row: McpGrantRow): boolean {
  return row.principalType === TENANT_DEFAULT
}

export function readTenantDefaultServerEffect(
  serverGrants: readonly McpServerGrantRow[],
  mcpServerId: string,
): McpGrantEffectChoice {
  const row = serverGrants.find((grant) => isTenantDefault(grant) && grant.mcpServerId === mcpServerId)
  if (!row) return "inherit"
  if (row.effect === "deny") return "deny"
  return row.enabled ? "allow" : "inherit"
}

export function readTenantDefaultToolEffects(
  toolGrants: readonly McpToolGrantRow[],
): Readonly<Record<string, McpGrantEffectChoice>> {
  const entries = toolGrants
    .filter(isTenantDefault)
    .filter((grant) => grant.effect === "deny" || grant.enabled)
    .map((grant) => [grant.mcpToolId, grant.effect === "deny" ? "deny" : "allow"] as const)
  return Object.fromEntries(entries)
}

export function readTenantDefaultCataloguePin(
  serverGrants: readonly McpServerGrantRow[],
  mcpServerId: string,
): number | null {
  const row = serverGrants.find((grant) => isTenantDefault(grant) && grant.mcpServerId === mcpServerId)
  return row ? row.pinnedCatalogueVersion : null
}

export interface McpTenantDefaultGrantPayload {
  readonly principal: { readonly principalType: "tenant_default" }
  readonly mcpServerId: string
  readonly serverEffect: McpGrantEffectChoice
  readonly pinnedCatalogueVersion: number
  readonly toolGrants: ReadonlyArray<{ readonly mcpToolId: string; readonly effect: "allow" | "deny" }>
}

export function buildTenantDefaultGrantPayload(input: {
  mcpServerId: string
  serverEffect: McpGrantEffectChoice
  pinnedCatalogueVersion: number
  toolEffects: Readonly<Record<string, McpGrantEffectChoice>>
  liveToolIds: readonly string[]
}): McpTenantDefaultGrantPayload {
  const live = new Set(input.liveToolIds)
  const toolGrants = Object.entries(input.toolEffects)
    .filter(([mcpToolId, effect]) => live.has(mcpToolId) && effect !== "inherit")
    .map(([mcpToolId, effect]) => ({ mcpToolId, effect: effect as "allow" | "deny" }))
    .sort((left, right) => left.mcpToolId.localeCompare(right.mcpToolId))

  return {
    principal: { principalType: "tenant_default" },
    mcpServerId: input.mcpServerId,
    serverEffect: input.serverEffect,
    pinnedCatalogueVersion: input.pinnedCatalogueVersion,
    toolGrants,
  }
}

export function summariseMcpToolAccess(input: {
  tools: readonly McpToolRow[]
  serverEffect: McpGrantEffectChoice
  toolEffects: Readonly<Record<string, McpGrantEffectChoice>>
}): McpToolAccessSummary {
  const live = input.tools.filter((tool) => tool.removedAt === null)
  const resolved = live.map((tool) => ({
    approvalState: tool.approvalState,
    toolEffect: input.toolEffects[tool.id] ?? "inherit",
    serverEffect: input.serverEffect,
  }))

  return {
    offered: resolved.filter((entry) => resolveMcpToolOffer(entry) === "offered").length,
    denied: resolved.filter(mcpToolAccessIsWithheld).length,
    awaitingReview: live.filter((tool) => mcpToolNeedsReview(tool.approvalState)).length,
    blocked: live.filter((tool) => tool.approvalState === "blocked").length,
  }
}

export type McpAccessTone = "success" | "warning" | "error"

export interface McpAccessReport {
  readonly message: string
  readonly tone: McpAccessTone
}

function readErrorCode(body: unknown): string {
  if (typeof body !== "object" || body === null) return ""
  const record = body as Record<string, unknown>
  return typeof record.code === "string" ? record.code : ""
}

export function describeMcpGrantSaveOutcome(input: { ok: boolean; status: number; body: unknown }): McpAccessReport {
  if (input.ok) return { message: "Access saved. Clients pick it up on their next config sync.", tone: "success" }
  const code = readErrorCode(input.body)
  if (code === "no_catalogue_to_pin") {
    return {
      message: "This server has no discovered tools yet. Refresh its tools first, then set access.",
      tone: "warning",
    }
  }
  if (code === "stale_catalogue_pin") {
    return { message: "The tool list moved while you were editing. Reload this panel and try again.", tone: "warning" }
  }
  if (input.status === 403) return { message: "You do not have permission to change MCP access.", tone: "error" }
  if (input.status === 409) {
    return { message: "One of those tools no longer belongs to this server. Reload this panel.", tone: "warning" }
  }
  return { message: "Access could not be saved. Reload this panel and try again.", tone: "error" }
}

export function describeMcpToolDecisionOutcome(input: {
  ok: boolean
  status: number
  body: unknown
  toolName: string
  state: string
}): McpAccessReport {
  if (input.ok) {
    if (input.state === "approved") {
      return { message: `${input.toolName} is offered again at the definition you accepted.`, tone: "success" }
    }
    if (input.state === "blocked") return { message: `${input.toolName} is blocked.`, tone: "success" }
    return { message: `${input.toolName} is withheld until it is reviewed again.`, tone: "success" }
  }
  if (readErrorCode(input.body) === "hash_mismatch") {
    return {
      message: `${input.toolName} changed again since it was shown to you. Reload this panel and read the new definition.`,
      tone: "warning",
    }
  }
  if (input.status === 403) return { message: "You do not have permission to review MCP tools.", tone: "error" }
  if (input.status === 404)
    return { message: `${input.toolName} no longer exists. Reload this panel.`, tone: "warning" }
  return { message: `${input.toolName} could not be updated. Try again.`, tone: "error" }
}

export function describeMcpBulkDecisionOutcome(input: { ok: boolean; status: number; body: unknown }): McpAccessReport {
  if (!input.ok) {
    if (input.status === 403) return { message: "You do not have permission to review MCP tools.", tone: "error" }
    return { message: "Those tools could not be updated. Reload this panel and try again.", tone: "error" }
  }
  const record = typeof input.body === "object" && input.body !== null ? (input.body as Record<string, unknown>) : {}
  const data = typeof record.data === "object" && record.data !== null ? (record.data as Record<string, unknown>) : {}
  const applied = Array.isArray(data.applied) ? data.applied.length : 0
  const rejected = Array.isArray(data.rejected) ? (data.rejected as unknown[]) : []
  const needsIndividual = rejected.filter(
    (entry) =>
      typeof entry === "object" &&
      entry !== null &&
      (entry as Record<string, unknown>).reason === "description_requires_individual_review",
  ).length

  if (rejected.length === 0) return { message: `Accepted ${applied} tool changes.`, tone: "success" }
  if (needsIndividual > 0) {
    return {
      message: `Accepted ${applied}. ${needsIndividual} carry wording that has to be read individually before it can be accepted.`,
      tone: "warning",
    }
  }
  return { message: `Accepted ${applied}. ${rejected.length} changed again and were skipped.`, tone: "warning" }
}
