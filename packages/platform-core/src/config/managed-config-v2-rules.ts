import type { ManagedConfigV2 } from "./managed-config-v2"
import { AgentHarness } from "../schemas/agent-harness"

type Body = ManagedConfigV2.Body
type Issue = ManagedConfigV2.Issue
type PolicyRule = ManagedConfigV2.PolicyRule
type Persona = ManagedConfigV2.Persona

export const BUILT_IN_AGENTS = [
  "build",
  "plan",
  "spec",
  "harness",
  "general",
  "explore",
  "orchestrator",
  "security-review",
  "code-review",
  "test-writer",
  "documentation",
  "title",
  "summary",
  "compaction",
] as const
export const BUILT_IN_PRIMARY_AGENTS = ["build", "plan"] as const

const EFFORT_ORDER = ["off", "low", "medium", "high", "max"] as const

const DEFAULT_AGENT_KEYS = ["desktop", "tui", "vscode", "webui", "bots", "fallback"] as const

const issue = (path: string, code: ManagedConfigV2.IssueCode, message: string): Issue => ({ path, code, message })

const nonEmpty = (value: string, path: string): Issue[] =>
  value.trim().length === 0 ? [issue(path, "empty_value", "value must not be empty")] : []

const ruleIssues = (rules: readonly PolicyRule[], base: string): Issue[] =>
  rules.flatMap((rule, index) => [
    ...nonEmpty(rule.permission, `${base}/${index}/permission`),
    ...nonEmpty(rule.pattern, `${base}/${index}/pattern`),
  ])

const ruleIdIssues = (rules: readonly PolicyRule[], base: string): Issue[] =>
  rules.flatMap((rule, index) =>
    rule.ruleId !== undefined && rules.findIndex((other) => other.ruleId === rule.ruleId) < index
      ? [issue(`${base}/${index}/ruleId`, "duplicate_name", `rule id ${rule.ruleId} appears more than once`)]
      : [],
  )

function duplicates(names: readonly string[], base: string, field: string): Issue[] {
  return names.flatMap((name, index) =>
    names.indexOf(name) < index
      ? [issue(`${base}/${index}/${field}`, "duplicate_name", `${name} appears more than once`)]
      : [],
  )
}

function strategyIssues(persona: Persona, path: string): Issue[] {
  if (persona.modelStrategy === "fixed" && !persona.model) {
    return [issue(`${path}/model`, "missing_model", "a fixed model strategy needs a model")]
  }
  if (persona.modelStrategy === "routed" && persona.routingRules.length === 0) {
    return [
      issue(`${path}/routingRules`, "missing_routing_rules", "a routed model strategy needs at least one routing rule"),
    ]
  }
  return []
}

function singlePersonaIssues(persona: Persona, path: string): Issue[] {
  const emptyConditions = persona.routingRules.flatMap((rule, index) =>
    rule.conditions.length === 0
      ? [
          issue(
            `${path}/routingRules/${index}/conditions`,
            "empty_value",
            "a routing rule needs at least one condition",
          ),
        ]
      : [],
  )
  return [
    ...nonEmpty(persona.name, `${path}/name`),
    ...nonEmpty(persona.prompt, `${path}/prompt`),
    ...ruleIssues(persona.permissions, `${path}/permissions`),
    ...strategyIssues(persona, path),
    ...emptyConditions,
  ]
}

function personaIssues(config: Body, prefix: string): Issue[] {
  const base = `${prefix}/personas`
  return [
    ...config.personas.flatMap((persona, index) => singlePersonaIssues(persona, `${base}/${index}`)),
    ...duplicates(
      config.personas.map((persona) => persona.name),
      base,
      "name",
    ),
  ]
}

function modelIssues(config: Body, prefix: string): Issue[] {
  const base = `${prefix}/approvedModels`
  const perModel = config.approvedModels.flatMap((model, index) => {
    const path = `${base}/${index}`
    const badLimit = model.limit && (model.limit.context === 0 || model.limit.input === 0)
    return [
      ...nonEmpty(model.providerId, `${path}/providerId`),
      ...nonEmpty(model.modelId, `${path}/modelId`),
      ...(badLimit ? [issue(`${path}/limit`, "invalid_limit", "context and input limits must be positive")] : []),
    ]
  })
  const keys = config.approvedModels.map((model) => `${model.providerId}/${model.modelId}`)
  return [...perModel, ...duplicates(keys, base, "modelId"), ...providerDefaultIssues(config, prefix, keys)]
}

function providerDefaultIssues(config: Body, prefix: string, approved: readonly string[]): Issue[] {
  const base = `${prefix}/providerDefaults`
  const unapproved = config.providerDefaults.flatMap((entry, index) =>
    approved.includes(`${entry.providerId}/${entry.modelId}`)
      ? []
      : [issue(`${base}/${index}/modelId`, "missing_model", "a provider default must name an approved model")],
  )
  return [
    ...unapproved,
    ...duplicates(
      config.providerDefaults.map((entry) => entry.providerId),
      base,
      "providerId",
    ),
  ]
}

function toolSurfaceIssues(config: Body, prefix: string): Issue[] {
  const commands = `${prefix}/commands`
  const servers = `${prefix}/mcpServers`
  const skills = `${prefix}/managedSkills`
  return [
    ...config.commands.flatMap((command, index) => [
      ...nonEmpty(command.name, `${commands}/${index}/name`),
      ...nonEmpty(command.prompt, `${commands}/${index}/prompt`),
    ]),
    ...config.mcpServers.flatMap((server, index) => [
      ...nonEmpty(server.id, `${servers}/${index}/id`),
      ...nonEmpty(server.name, `${servers}/${index}/name`),
    ]),
    ...config.managedSkills.flatMap((skill, index) => nonEmpty(skill.name, `${skills}/${index}/name`)),
    ...duplicates(
      config.commands.map((command) => command.name),
      commands,
      "name",
    ),
    ...duplicates(
      config.mcpServers.map((server) => server.name),
      servers,
      "name",
    ),
    ...duplicates(
      config.managedSkills.map((skill) => skill.name),
      skills,
      "name",
    ),
  ]
}

const isOneOf = (name: string, candidates: readonly string[]) => candidates.includes(name)

const isEnabledBuiltIn = (config: Body, name: string, candidates: readonly string[]) =>
  isOneOf(name, candidates) && !config.disabledNativeAgents.includes(name)

const canBeDefault = (config: Body, name: string) =>
  config.personas.some((persona) => persona.name === name && persona.role !== "subagent") ||
  isEnabledBuiltIn(config, name, BUILT_IN_PRIMARY_AGENTS)

const isKnownAgent = (config: Body, name: string) =>
  config.personas.some((persona) => persona.name === name) || isEnabledBuiltIn(config, name, BUILT_IN_AGENTS)

function builtInIssues(config: Body, prefix: string): Issue[] {
  return config.disabledNativeAgents.flatMap((name, index) =>
    isOneOf(name, BUILT_IN_AGENTS)
      ? []
      : [issue(`${prefix}/disabledNativeAgents/${index}`, "unknown_built_in_agent", `${name} is not a built-in agent`)],
  )
}

function defaultAgentIssues(config: Body, prefix: string): Issue[] {
  return DEFAULT_AGENT_KEYS.flatMap((key) => {
    const name = config.defaultAgents[key]
    if (name === undefined || canBeDefault(config, name)) return []
    return [issue(`${prefix}/defaultAgents/${key}`, "unknown_default_agent", `${name} is not an enabled primary agent`)]
  })
}

function commandAgentIssues(config: Body, prefix: string): Issue[] {
  return config.commands.flatMap((command, index) =>
    command.agent === undefined || isKnownAgent(config, command.agent)
      ? []
      : [issue(`${prefix}/commands/${index}/agent`, "unknown_agent", `${command.agent} is not an enabled agent`)],
  )
}

function effortIssues(config: Body, prefix: string): Issue[] {
  const policy = config.effortPolicy
  if (!policy) return []
  const aboveMax =
    policy.defaultEffort !== "auto" &&
    EFFORT_ORDER.indexOf(policy.defaultEffort) > EFFORT_ORDER.indexOf(policy.maxEffort)
  const autoForbidden = policy.defaultEffort === "auto" && !policy.allowAuto
  return aboveMax || autoForbidden
    ? [
        issue(
          `${prefix}/effortPolicy/defaultEffort`,
          "effort_out_of_range",
          "the default effort is outside the effort policy",
        ),
      ]
    : []
}

function checkScriptIssues(harness: AgentHarness.Definition, base: string): Issue[] {
  const mismatched = AgentHarness.mismatchedDigests(harness).map((index) =>
    issue(`${base}/${index}/digest`, "digest_mismatch", "the digest is not the SHA-256 of the content"),
  )
  const names = (harness.checkScripts ?? []).map((script) => script.name)
  return [...mismatched, ...duplicates(names, base, "name")]
}

function harnessIssues(config: Body, prefix: string): Issue[] {
  return config.personas.flatMap((persona, index) =>
    persona.harness ? checkScriptIssues(persona.harness, `${prefix}/personas/${index}/harness/checkScripts`) : [],
  )
}

export function semanticIssues(config: Body, prefix: string): Issue[] {
  return [
    ...nonEmpty(config.version, `${prefix}/version`),
    ...ruleIssues(config.toolPermissions, `${prefix}/toolPermissions`),
    ...ruleIdIssues(config.toolPermissions, `${prefix}/toolPermissions`),
    ...personaIssues(config, prefix),
    ...modelIssues(config, prefix),
    ...toolSurfaceIssues(config, prefix),
    ...builtInIssues(config, prefix),
    ...defaultAgentIssues(config, prefix),
    ...commandAgentIssues(config, prefix),
    ...effortIssues(config, prefix),
    ...harnessIssues(config, prefix),
  ]
}
