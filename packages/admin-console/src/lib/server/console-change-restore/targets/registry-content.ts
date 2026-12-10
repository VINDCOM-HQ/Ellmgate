import { and, eq } from "drizzle-orm"
import { db } from "#db"
import {
  agentPersonaTable,
  agentsMdRoleAssignmentTable,
  agentsMdTemplateTable,
  agentsMdUserAssignmentTable,
  declarativePluginTable,
  managedCommandTable,
  managedSkillTable,
  mcpServerTable,
  mcpToolTable,
} from "#schema"
import { AgentsMd } from "@vindcom/platform-core/schemas/agents-md"
import { McpServerControlPlane } from "@vindcom/platform-core/schemas/mcp-server"
import { ApiError } from "@vindcom/platform-core/http/api-error"
import { requireRole, validateCsrf } from "../../auth"
import { ConfigPublisher } from "../../config-publisher"
import { clearConsoleAssistantPersonaIfMatches } from "../../assistant-persona"
import { BuiltInPersonaSeeds } from "../../built-in-persona-seeds"
import { CommandInput } from "../../command-input"
import { DeclarativePluginInput } from "../../declarative-plugin-input"
import { validateDeclarativePluginIdentity } from "../../declarative-plugin-validation"
import { PersonaDefaultGuard } from "../../persona-default-guard"
import { PersonaInput } from "../../persona-input"
import { SkillInput } from "../../skill-input"
import { isUniqueViolation, skillNameTaken } from "../../skill-name-conflict"
import { publishAgentsMdChange } from "../../agents-md/http"
import { getAgentsMdTemplate, setAgentsMdDefault, updateAgentsMdTemplate } from "../../agents-md/templates"
import {
  type AgentsMdUserAssignmentView,
  listAgentsMdAssignments,
  listAgentsMdRoleAssignments,
  replaceAgentsMdRoleAssignments,
  setAgentsMdUserAssignment,
} from "../../agents-md/assignments"
import { applyMcpToolDecision } from "../../mcp-discovery-inventory"
import { resolveObserverUserId } from "../../mcp-discovery-store"
import { queueMcpDiscoveryForSave } from "../../mcp-discovery-queue"
import { mcpServerApprovalNeedsAttribution, resolveMcpServerApprovalState } from "../../mcp-approval"
import { assertServerIdentityAvailable } from "../../mcp-oauth-client"
import { readTenantField } from "../../secret-fields"
import { ConsoleRestore } from "../target"

type Values = ConsoleRestore.Values

const MANAGE_AI = "manage_ai"

function nullsOf(values: Values, nullable: readonly string[]): Record<string, null> {
  return Object.fromEntries(nullable.filter((field) => field in values && values[field] === null).map((field) => [field, null]))
}

function withoutNulls(values: Values, nullable: readonly string[]): Record<string, unknown> {
  return Object.fromEntries(Object.entries(values).filter(([field, value]) => !(nullable.includes(field) && value === null)))
}

const REFUSED_STATUSES = new Set([400, 404, 409, 422])

function refusedBy(error: ApiError | null): ApiError {
  if (error === null) return ConsoleRestore.invalid("Another object already uses this name")
  if (error.code === "restore_invalid" || error.code === "changed_since") return error
  return REFUSED_STATUSES.has(error.status) ? ConsoleRestore.invalid(error.message) : error
}

async function revalidated<T>(write: () => Promise<T>): Promise<T> {
  try {
    return await write()
  } catch (error) {
    if (error instanceof ApiError) throw refusedBy(error)
    if (isUniqueViolation(error)) throw refusedBy(null)
    throw error
  }
}

async function publish(tenantId: string, source: string): Promise<void> {
  await ConfigPublisher.publishConfigChanged(tenantId, source)
}

async function authorizeWithCsrf(request: Request): ReturnType<ConsoleRestore.Target["authorize"]> {
  const auth = await requireRole(request, MANAGE_AI)
  if (auth.session) validateCsrf(request, auth.session)
  return auth
}

const PERSONA_FIELDS = [
  "name",
  "description",
  "specialty",
  "mode",
  "prompt",
  "color",
  "hidden",
  "modelStrategy",
  "model",
  "routingRules",
  "permission",
  "enabled",
] as const

const PERSONA_NULLABLE = ["description", "specialty", "color"] as const

async function lockedPersona(tenantId: string, id: string) {
  const [row] = await db()
    .select()
    .from(agentPersonaTable)
    .where(and(eq(agentPersonaTable.tenantId, tenantId), eq(agentPersonaTable.id, id)))
    .for("update")
  return row ?? null
}

type PersonaRow = NonNullable<Awaited<ReturnType<typeof lockedPersona>>>

async function assertPersonaName(tenantId: string, existing: PersonaRow, name: string | undefined): Promise<void> {
  if (name === undefined || name === existing.name) return
  if (BuiltInPersonaSeeds.isBuiltIn(existing.name)) throw ConsoleRestore.invalid("Built-in agents cannot be renamed.")
  const [duplicate] = await db()
    .select({ id: agentPersonaTable.id })
    .from(agentPersonaTable)
    .where(and(eq(agentPersonaTable.tenantId, tenantId), eq(agentPersonaTable.name, name)))
    .limit(1)
  if (duplicate) throw ConsoleRestore.invalid("A persona with this name already exists")
}

function assertPersonaStrategy(existing: PersonaRow, update: PersonaInput.Update): void {
  const strategy = update.modelStrategy ?? existing.modelStrategy
  const model = update.model !== undefined ? update.model : existing.model
  if (strategy === "fixed" && !model) throw ConsoleRestore.invalid("Model is required when model strategy is 'fixed'")
  const rules = update.routingRules ?? existing.routingRules
  if (strategy === "routed" && rules.length === 0) {
    throw ConsoleRestore.invalid("At least one routing rule is required when model strategy is 'routed'")
  }
}

function guardedPersonaFields(update: PersonaInput.Update): PersonaDefaultGuard.Fields {
  return {
    ...(update.name !== undefined ? { name: update.name } : {}),
    ...(update.mode !== undefined ? { mode: update.mode } : {}),
    ...(update.enabled !== undefined ? { enabled: update.enabled } : {}),
    ...(update.hidden !== undefined ? { hidden: update.hidden } : {}),
  }
}

const persona: ConsoleRestore.Target = {
  resource: "personas",
  authorize: ConsoleRestore.permission(MANAGE_AI),
  fields: PERSONA_FIELDS,
  secretFields: [],
  recreate: false,
  current: async (tenantId, resourceKey) => lockedPersona(tenantId, ConsoleRestore.key(resourceKey)),
  apply: async ({ actor, resourceKey, values }) => {
    const id = ConsoleRestore.key(resourceKey)
    const existing = await lockedPersona(actor.tenantId, id)
    if (!existing) throw ConsoleRestore.invalid("The persona no longer exists")
    const update = ConsoleRestore.parse(PersonaInput.Update, withoutNulls(values, PERSONA_NULLABLE))
    await assertPersonaName(actor.tenantId, existing, update.name)
    assertPersonaStrategy(existing, update)
    await revalidated(() =>
      PersonaDefaultGuard.assertAllowed(actor.tenantId, { kind: "update", id, fields: guardedPersonaFields(update) }),
    )
    const [updated] = await revalidated(() =>
      db()
        .update(agentPersonaTable)
        .set({ ...update, ...nullsOf(values, PERSONA_NULLABLE) })
        .where(and(eq(agentPersonaTable.tenantId, actor.tenantId), eq(agentPersonaTable.id, id)))
        .returning(),
    )
    if (!updated) throw ConsoleRestore.staleWrite()
    if (update.enabled === false) await clearConsoleAssistantPersonaIfMatches(actor.tenantId, existing.name)
    return { before: existing, after: updated }
  },
  publish: (tenantId) => publish(tenantId, "personas"),
}

const SKILL_FIELDS = ["name", "description", "content", "disabled"] as const

async function lockedSkill(tenantId: string, id: string) {
  const [row] = await db()
    .select()
    .from(managedSkillTable)
    .where(and(eq(managedSkillTable.tenantId, tenantId), eq(managedSkillTable.id, id)))
    .for("update")
  return row ?? null
}

const skill: ConsoleRestore.Target = {
  resource: "skills",
  authorize: ConsoleRestore.permission(MANAGE_AI),
  fields: SKILL_FIELDS,
  secretFields: [],
  recreate: false,
  current: async (tenantId, resourceKey) => lockedSkill(tenantId, ConsoleRestore.key(resourceKey)),
  apply: async ({ actor, resourceKey, values }) => {
    const id = ConsoleRestore.key(resourceKey)
    const existing = await lockedSkill(actor.tenantId, id)
    if (!existing) throw ConsoleRestore.invalid("The skill no longer exists")
    const update = ConsoleRestore.parse(SkillInput.Update, values)
    if (update.name !== undefined && (await skillNameTaken(actor.tenantId, update.name, id))) {
      throw ConsoleRestore.invalid("A skill with this name already exists (names are compared ignoring case)")
    }
    const [updated] = await revalidated(() =>
      db()
        .update(managedSkillTable)
        .set(update)
        .where(and(eq(managedSkillTable.tenantId, actor.tenantId), eq(managedSkillTable.id, id)))
        .returning(),
    )
    if (!updated) throw ConsoleRestore.staleWrite()
    return { before: existing, after: updated }
  },
  publish: (tenantId) => publish(tenantId, "skills"),
}

const COMMAND_FIELDS = ["name", "template", "description", "agent", "model", "subtask"] as const

const COMMAND_NULLABLE = ["description", "agent", "model", "subtask"] as const

async function lockedCommand(tenantId: string, id: string) {
  const [row] = await db()
    .select()
    .from(managedCommandTable)
    .where(and(eq(managedCommandTable.tenantId, tenantId), eq(managedCommandTable.id, id)))
    .for("update")
  return row ?? null
}

async function recreateCommand(tenantId: string, id: string, values: Values) {
  const input = ConsoleRestore.parse(CommandInput.Create, withoutNulls(values, COMMAND_NULLABLE))
  const [created] = await revalidated(() =>
    db()
      .insert(managedCommandTable)
      .values({ ...input, ...nullsOf(values, COMMAND_NULLABLE), id, tenantId })
      .returning(),
  )
  if (!created) throw ConsoleRestore.staleWrite()
  return { before: null, after: created }
}

const command: ConsoleRestore.Target = {
  resource: "commands",
  authorize: ConsoleRestore.permission(MANAGE_AI),
  fields: COMMAND_FIELDS,
  secretFields: [],
  recreate: true,
  current: async (tenantId, resourceKey) => lockedCommand(tenantId, ConsoleRestore.key(resourceKey)),
  apply: async ({ actor, resourceKey, values, current }) => {
    const id = ConsoleRestore.key(resourceKey)
    if (current === null) return recreateCommand(actor.tenantId, id, values)
    const existing = await lockedCommand(actor.tenantId, id)
    if (!existing) throw ConsoleRestore.staleWrite()
    const update = ConsoleRestore.parse(CommandInput.Update, withoutNulls(values, COMMAND_NULLABLE))
    const [updated] = await revalidated(() =>
      db()
        .update(managedCommandTable)
        .set({ ...update, ...nullsOf(values, COMMAND_NULLABLE) })
        .where(and(eq(managedCommandTable.tenantId, actor.tenantId), eq(managedCommandTable.id, id)))
        .returning(),
    )
    if (!updated) throw ConsoleRestore.staleWrite()
    return { before: existing, after: updated }
  },
  publish: (tenantId) => publish(tenantId, "commands"),
}

const PLUGIN_FIELDS = ["name", "description", "manifest", "allowedHosts", "enabled"] as const

async function lockedPlugin(tenantId: string, id: string) {
  const [row] = await db()
    .select()
    .from(declarativePluginTable)
    .where(and(eq(declarativePluginTable.tenantId, tenantId), eq(declarativePluginTable.id, id)))
    .for("update")
  return row ?? null
}

async function assertPluginNameFree(tenantId: string, name: string, exceptId: string): Promise<void> {
  const [duplicate] = await db()
    .select({ id: declarativePluginTable.id })
    .from(declarativePluginTable)
    .where(and(eq(declarativePluginTable.tenantId, tenantId), eq(declarativePluginTable.name, name)))
    .limit(1)
  if (duplicate && duplicate.id !== exceptId) {
    throw ConsoleRestore.invalid("A declarative plugin with this name already exists")
  }
}

function assertPluginIdentity(name: string, manifest: Record<string, unknown>): void {
  const errors = validateDeclarativePluginIdentity(name, manifest)
  if (errors.length > 0) throw ConsoleRestore.invalid(errors.join("; "))
}

function pluginUpdate(values: Values): DeclarativePluginInput.Update {
  const update = ConsoleRestore.parse(DeclarativePluginInput.Update, values)
  if (update.secrets !== undefined) throw ConsoleRestore.invalid("Plugin secrets are never restored")
  return update
}

async function recreatePlugin(tenantId: string, id: string, values: Values) {
  const update = pluginUpdate(values)
  if (update.name === undefined || update.manifest === undefined) {
    throw ConsoleRestore.invalid("The recorded plugin has no name or manifest to recreate it from")
  }
  assertPluginIdentity(update.name, update.manifest)
  await assertPluginNameFree(tenantId, update.name, id)
  const [created] = await revalidated(() =>
    db()
      .insert(declarativePluginTable)
      .values({
        id,
        tenantId,
        name: update.name ?? "",
        description: update.description ?? "",
        manifest: update.manifest ?? {},
        allowedHosts: update.allowedHosts ?? [],
        enabled: update.enabled ?? true,
        secretsEnc: null,
      })
      .returning(),
  )
  if (!created) throw ConsoleRestore.staleWrite()
  return { before: null, after: created }
}

const declarativePlugin: ConsoleRestore.Target = {
  resource: "declarative-plugins",
  authorize: ConsoleRestore.permission(MANAGE_AI),
  fields: PLUGIN_FIELDS,
  secretFields: ["secrets"],
  recreate: true,
  current: async (tenantId, resourceKey) => lockedPlugin(tenantId, ConsoleRestore.key(resourceKey)),
  apply: async ({ actor, resourceKey, values, current }) => {
    const id = ConsoleRestore.key(resourceKey)
    if (current === null) return recreatePlugin(actor.tenantId, id, values)
    const existing = await lockedPlugin(actor.tenantId, id)
    if (!existing) throw ConsoleRestore.staleWrite()
    const update = pluginUpdate(values)
    assertPluginIdentity(update.name ?? existing.name, update.manifest ?? existing.manifest)
    if (update.name !== undefined && update.name !== existing.name) {
      await assertPluginNameFree(actor.tenantId, update.name, id)
    }
    const [updated] = await revalidated(() =>
      db()
        .update(declarativePluginTable)
        .set({ ...update, updatedAt: new Date() })
        .where(and(eq(declarativePluginTable.tenantId, actor.tenantId), eq(declarativePluginTable.id, id)))
        .returning(),
    )
    if (!updated) throw ConsoleRestore.staleWrite()
    return { before: existing, after: updated }
  },
  publish: (tenantId) => publish(tenantId, "declarativePlugins"),
}

const TEMPLATE_FIELDS = ["name", "description", "content", "isDefault"] as const

const agentsMdTemplate: ConsoleRestore.Target = {
  resource: "agents-md.templates",
  authorize: ConsoleRestore.permission(MANAGE_AI),
  fields: TEMPLATE_FIELDS,
  secretFields: [],
  recreate: false,
  current: async (tenantId, resourceKey) => {
    const id = ConsoleRestore.key(resourceKey)
    await ConsoleRestore.lockRows(agentsMdTemplateTable, eq(agentsMdTemplateTable.tenantId, tenantId))
    return getAgentsMdTemplate(tenantId, id)
  },
  apply: async ({ actor, resourceKey, values }) => {
    const update = ConsoleRestore.parse(AgentsMd.TemplateUpdate, values)
    const change = await revalidated(() =>
      updateAgentsMdTemplate(actor.tenantId, actor.userId, ConsoleRestore.key(resourceKey), update),
    )
    if (!change.after) throw ConsoleRestore.staleWrite()
    return { before: change.before, after: change.after }
  },
  publish: async (tenantId) => publishAgentsMdChange(tenantId),
}

const agentsMdDefault: ConsoleRestore.Target = {
  resource: "agents-md.default",
  authorize: ConsoleRestore.permission(MANAGE_AI),
  fields: ["templateId"],
  secretFields: [],
  recreate: false,
  current: async (tenantId) => {
    await ConsoleRestore.lockRows(agentsMdTemplateTable, eq(agentsMdTemplateTable.tenantId, tenantId))
    return { templateId: (await listAgentsMdAssignments(tenantId)).defaultTemplateId }
  },
  apply: async ({ actor, values }) => {
    const update = ConsoleRestore.parse(AgentsMd.DefaultUpdate, values)
    const change = await revalidated(() => setAgentsMdDefault(actor.tenantId, actor.userId, update.templateId))
    return { before: { templateId: change.before?.id ?? null }, after: { templateId: change.after?.id ?? null } }
  },
  publish: async (tenantId) => publishAgentsMdChange(tenantId),
}

function recordedRoleAssignments(values: Values): Values {
  const recorded = Array.isArray(values.assignments) ? values.assignments : []
  const ordered = [...recorded].sort((left, right) => priorityOf(left) - priorityOf(right))
  return {
    assignments: ordered.map((entry) =>
      typeof entry === "object" && entry !== null
        ? ConsoleRestore.pickDefined(entry as Values, ["roleId", "templateId"])
        : entry,
    ),
  }
}

function priorityOf(entry: unknown): number {
  if (typeof entry !== "object" || entry === null) return 0
  const priority = (entry as Values).priority
  return typeof priority === "number" ? priority : 0
}

const agentsMdRoleAssignments: ConsoleRestore.Target = {
  resource: "agents-md.assignments.roles",
  authorize: ConsoleRestore.permission(MANAGE_AI),
  fields: ["assignments"],
  secretFields: [],
  recreate: false,
  current: async (tenantId) => {
    await ConsoleRestore.lockRows(agentsMdRoleAssignmentTable, eq(agentsMdRoleAssignmentTable.tenantId, tenantId))
    return { assignments: await listAgentsMdRoleAssignments(tenantId) }
  },
  apply: async ({ actor, values }) => {
    const body = ConsoleRestore.parse(AgentsMd.RoleAssignments, recordedRoleAssignments(values))
    const change = await revalidated(() => replaceAgentsMdRoleAssignments(actor.tenantId, body.assignments))
    return { before: { assignments: change.before }, after: { assignments: change.after } }
  },
  publish: async (tenantId) => publishAgentsMdChange(tenantId),
}

async function userAssignment(tenantId: string, userId: string): Promise<Values | null> {
  const [row] = await db()
    .select({ templateId: agentsMdUserAssignmentTable.templateId, templateName: agentsMdTemplateTable.name })
    .from(agentsMdUserAssignmentTable)
    .innerJoin(
      agentsMdTemplateTable,
      and(
        eq(agentsMdTemplateTable.tenantId, agentsMdUserAssignmentTable.tenantId),
        eq(agentsMdTemplateTable.id, agentsMdUserAssignmentTable.templateId),
      ),
    )
    .where(and(eq(agentsMdUserAssignmentTable.tenantId, tenantId), eq(agentsMdUserAssignmentTable.userId, userId)))
    .limit(1)
  return row ?? null
}

function assignmentView(entry: AgentsMdUserAssignmentView | null): Values | null {
  return entry ? { templateId: entry.templateId, templateName: entry.templateName } : null
}

const agentsMdUserAssignment: ConsoleRestore.Target = {
  resource: "agents-md.assignments.users",
  authorize: ConsoleRestore.permission(MANAGE_AI),
  fields: ["templateId"],
  secretFields: [],
  recreate: true,
  current: async (tenantId, resourceKey) => {
    const userId = ConsoleRestore.key(resourceKey)
    await ConsoleRestore.lockRows(
      agentsMdUserAssignmentTable,
      and(eq(agentsMdUserAssignmentTable.tenantId, tenantId), eq(agentsMdUserAssignmentTable.userId, userId)),
    )
    return userAssignment(tenantId, userId)
  },
  apply: async ({ actor, resourceKey, values }) => {
    const reference = ConsoleRestore.parse(AgentsMd.TemplateReference, values)
    const change = await revalidated(() =>
      setAgentsMdUserAssignment(actor.tenantId, ConsoleRestore.key(resourceKey), reference.templateId),
    )
    if (!change.after) throw ConsoleRestore.staleWrite()
    return { before: assignmentView(change.before), after: assignmentView(change.after) ?? {} }
  },
  publish: async (tenantId) => publishAgentsMdChange(tenantId),
}

const MCP_SERVER_FIELDS = [
  "name",
  "description",
  "url",
  "enabled",
  "credentialMode",
  "oauthClientId",
  "resourceIndicator",
  "requestedScopes",
  "connectTimeoutMs",
  "toolCallTimeoutMs",
  "annotationTrust",
  "capturePayloads",
] as const

const MCP_SERVER_NULLABLE = ["description", "resourceIndicator"] as const

const MCP_SECRET_FIELDS = ["secrets", "headers", "tenantCredential", "env"] as const

const CREDENTIAL_LINKS = ["credentialMode", "oauthClientId"] as const

async function lockedServer(tenantId: string, id: string) {
  const [row] = await db()
    .select()
    .from(mcpServerTable)
    .where(and(eq(mcpServerTable.tenantId, tenantId), eq(mcpServerTable.id, id)))
    .for("update")
  return row ?? null
}

type ServerRow = NonNullable<Awaited<ReturnType<typeof lockedServer>>>

function assertCredentialLinksKept(existing: ServerRow, values: Values): void {
  const changed = CREDENTIAL_LINKS.filter((field) => field in values && values[field] !== existing[field])
  if (changed.length > 0) {
    throw ConsoleRestore.invalid(
      "Changing the credential mode or OAuth client of an MCP server purges or provisions credentials, so it is not restored from the history; change it on the MCP server page.",
      { fields: changed },
    )
  }
}

function serverUpdate(values: Values): McpServerControlPlane.Update {
  const plain = Object.fromEntries(
    Object.entries(withoutNulls(values, MCP_SERVER_NULLABLE)).filter(
      ([field]) => !CREDENTIAL_LINKS.some((link) => link === field),
    ),
  )
  return ConsoleRestore.parse(McpServerControlPlane.Update, plain)
}

async function approvalColumns(existing: ServerRow, actor: ConsoleRestore.Input["actor"]) {
  const approvalState = resolveMcpServerApprovalState(existing.approvalState)
  if (!mcpServerApprovalNeedsAttribution(existing.approvalState)) return { approvalState }
  return {
    approvalState,
    approvedBy: await resolveObserverUserId(actor),
    approvedByEmail: actor.email,
    approvedAt: new Date(),
  }
}

function discoveryState(row: ServerRow, headers: Record<string, string>) {
  return {
    type: row.type,
    url: row.url,
    slug: row.slug,
    credentialMode: row.credentialMode,
    enabled: row.enabled,
    approvalState: row.approvalState,
    connectTimeoutMs: row.connectTimeoutMs,
    headers,
  }
}

const mcpServer: ConsoleRestore.Target = {
  resource: "mcp-servers",
  authorize: authorizeWithCsrf,
  fields: MCP_SERVER_FIELDS,
  secretFields: MCP_SECRET_FIELDS,
  recreate: false,
  current: async (tenantId, resourceKey) => lockedServer(tenantId, ConsoleRestore.key(resourceKey)),
  apply: async ({ actor, resourceKey, values }) => {
    const id = ConsoleRestore.key(resourceKey)
    const existing = await lockedServer(actor.tenantId, id)
    if (!existing) throw ConsoleRestore.invalid("The MCP server no longer exists")
    assertCredentialLinksKept(existing, values)
    const update = serverUpdate(values)
    if (update.secrets !== undefined || update.headers !== undefined || update.tenantCredential !== undefined) {
      throw ConsoleRestore.invalid("MCP server secrets, headers and credentials are never restored")
    }
    if (update.name !== undefined) {
      await revalidated(() => assertServerIdentityAvailable(actor.tenantId, { name: update.name, excludeId: id }))
    }
    const [updated] = await revalidated(async () =>
      db()
        .update(mcpServerTable)
        .set({ ...update, ...nullsOf(values, MCP_SERVER_NULLABLE), ...(await approvalColumns(existing, actor)) })
        .where(and(eq(mcpServerTable.tenantId, actor.tenantId), eq(mcpServerTable.id, id)))
        .returning(),
    )
    if (!updated) throw ConsoleRestore.staleWrite()
    const headers = await readTenantField<Record<string, string>>(existing.headersEnc, actor.tenantId, {}, "mcp_server.headers")
    const queued = await queueMcpDiscoveryForSave({
      tenantId: actor.tenantId,
      mcpServerId: id,
      before: discoveryState(existing, headers),
      after: discoveryState(updated, headers),
      credentialTouched: false,
    })
    return { before: existing, after: updated, details: queued ? { discoveryQueued: queued } : {} }
  },
  publish: (tenantId) => publish(tenantId, "mcp-servers"),
}

const APPROVAL_STATES = ["approved", "blocked", "pending"] as const

type ApprovalState = (typeof APPROVAL_STATES)[number]

function isApprovalState(value: unknown): value is ApprovalState {
  return APPROVAL_STATES.some((state) => state === value)
}

async function lockedTool(tenantId: string, toolId: string) {
  const [row] = await db()
    .select({
      id: mcpToolTable.id,
      mcpServerId: mcpToolTable.mcpServerId,
      definitionHash: mcpToolTable.definitionHash,
      approvalState: mcpToolTable.approvalState,
      approvedDefinitionHash: mcpToolTable.approvedDefinitionHash,
    })
    .from(mcpToolTable)
    .where(and(eq(mcpToolTable.tenantId, tenantId), eq(mcpToolTable.id, toolId)))
    .for("update")
  return row ?? null
}

function approvalView(row: { readonly approvalState: string; readonly approvedDefinitionHash: string | null }) {
  return { approvalState: row.approvalState, approvedDefinitionHash: row.approvedDefinitionHash }
}

function approvedHash(values: Values, definitionHash: string): string {
  const recorded = values.approvedDefinitionHash
  if (typeof recorded !== "string") {
    throw ConsoleRestore.invalid(
      "The approval was recorded without the tool definition it approved, so it cannot be restored; review the tool and approve its current definition on the MCP server page.",
    )
  }
  if (recorded !== definitionHash) {
    throw ConsoleRestore.invalid(
      "The tool's definition changed after this approval, so the approval cannot be restored; review the new definition and approve it on the MCP server page.",
    )
  }
  return recorded
}

const mcpToolApproval: ConsoleRestore.Target = {
  resource: "mcp-servers.tools.approval",
  authorize: authorizeWithCsrf,
  fields: ["approvalState", "approvedDefinitionHash"],
  secretFields: [],
  recreate: false,
  current: async (tenantId, resourceKey) => {
    const tool = await lockedTool(tenantId, ConsoleRestore.key(resourceKey))
    return tool ? approvalView(tool) : null
  },
  apply: async ({ actor, resourceKey, values }) => {
    const toolId = ConsoleRestore.key(resourceKey)
    const tool = await lockedTool(actor.tenantId, toolId)
    if (!tool) throw ConsoleRestore.invalid("The MCP tool no longer exists")
    const state = values.approvalState
    if (!isApprovalState(state)) throw ConsoleRestore.invalid()
    const definitionHash = state === "approved" ? approvedHash(values, tool.definitionHash) : null
    const applied = await applyMcpToolDecision({
      tenantId: actor.tenantId,
      serverId: tool.mcpServerId,
      toolId,
      state,
      definitionHash,
      approvedBy: state === "approved" ? await resolveObserverUserId(actor) : null,
      clearDrift: true,
      now: new Date(),
    })
    if (applied === 0) throw ConsoleRestore.staleWrite()
    const after = await lockedTool(actor.tenantId, toolId)
    return {
      before: approvalView(tool),
      after: after ? approvalView(after) : { approvalState: state, approvedDefinitionHash: definitionHash },
      details: { mcpServerId: tool.mcpServerId, mcpToolId: toolId, state, definitionHash: tool.definitionHash },
    }
  },
  publish: async () => undefined,
}

export const registryContentRestoreTargets: readonly ConsoleRestore.Target[] = [
  persona,
  skill,
  command,
  declarativePlugin,
  agentsMdTemplate,
  agentsMdDefault,
  agentsMdRoleAssignments,
  agentsMdUserAssignment,
  mcpServer,
  mcpToolApproval,
]
