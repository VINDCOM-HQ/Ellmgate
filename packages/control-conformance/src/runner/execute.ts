import { bind, bindSecret, newScope, rememberSecret, renderText, renderValue, type RenderScope } from "../case/render"
import { ControlCase } from "../case/schema"
import { FakeIdpScript } from "../fakes/schema"
import { readProfileFile } from "../engine/fixture"
import { changeEngineFile, clearEngineFiles, engineFileFailures } from "./engine-files"
import type { AuditReader } from "../console/audit"
import { Principals } from "../console/principals"
import { runSteps, type StepContext } from "../console/steps"
import {
  type FakeEndpoint,
  fakeFailures,
  type FakeJournals,
  loadFake,
  NO_FAKE_JOURNALS,
  readJournals,
} from "../fakes/control"
import type { ConsoleClient } from "../stack/console-client"
import { CONTROL_HEADER, type JournalEntry, JournalSchema } from "../upstream/server"
import { checkExpectation, journalFailures, redactForReport, uncheckedWithoutRequest } from "./assert"
import {
  type AfterApproval,
  callEngineStep,
  type EngineCaller,
  refreshBeforeTurn,
  runEngineTurn,
  type SignInRefusal,
} from "../engine/client"
import { sendWebuiTurn, type WebuiCaller } from "../webui/turn"
import { callGateway, callGatewayWithKey } from "../webui/gateway-call"
import type { GatewayCaller, KeyGatewayCaller } from "../console/steps"
import { HeaderCheck } from "../case/header-check"
import { turnAttachments } from "./attachments"
import { sendIntegration, type Sent } from "./integration"
import { NO_ENGINE_FACTS, type Outcome, type PriorSend } from "./outcome"
import type { BotSession } from "../bot/lane"

export type Target = {
  readonly gatewayUrl: string
  readonly upstreamUrl: string
  readonly controlToken: string
  readonly ownerPassword?: string
  readonly defaultKey: string
  readonly presets: Readonly<Record<string, string>>
  readonly models: Readonly<Record<string, string>>
  readonly scripted: boolean
  readonly maxTokens: number
  readonly surface: ControlCase.Surface
  readonly webui: WebuiCaller | null
  readonly ownerWebui?: () => Promise<WebuiCaller>
  readonly engine: (EngineCaller & { readonly agent: string | null }) | null
}

export type CaseRun = { readonly failures: readonly string[]; readonly outcome: Outcome | null }

export type FakeTargets = {
  readonly mcp: FakeEndpoint | null
  readonly web: FakeEndpoint | null
  readonly idp: FakeEndpoint | null
  readonly mcpSecret: string
}

export type CaseHooks = {
  readonly consoleUrl: string
  readonly cell: string
  readonly audit: AuditReader
  readonly ownerAppToken: () => Promise<string>
  readonly refresh: (target: ControlCase.RefreshStep["refresh"]) => Promise<void>
  readonly clock: (advanceMs: number) => Promise<void>
  readonly fakes: FakeTargets
  readonly engineRoot?: string
  readonly actAs: (target: Target, principal: string, principals: Principals) => Promise<Target>
  readonly engineFor: (principal: string, principals: Principals | null) => Promise<NonNullable<Target["engine"]>>
  readonly botSession: (bot: unknown) => Promise<BotSession>
  readonly ownerSecrets: () => readonly string[]
  readonly release: () => Promise<string[]>
  readonly deactivateLicence?: () => Promise<void>
  readonly communityLicence?: () => Promise<void>
  readonly restoreLicence?: () => Promise<void>
  readonly deviceRoutes?: (state: ControlCase.ConsoleDeviceRoutesStep["consoleDeviceRoutes"]) => Promise<void>
  readonly rotateRecoveryKey?: () => Promise<string>
}

async function control(target: Target, path: string, init: RequestInit = {}): Promise<Response> {
  return fetch(`${target.upstreamUrl}/__control/${path}`, {
    ...init,
    headers: { [CONTROL_HEADER]: target.controlToken, "content-type": "application/json" },
  })
}

async function journal(target: Target): Promise<JournalEntry[]> {
  const response = await control(target, "journal")
  if (response.status !== 200) throw new Error(`the provider journal answered ${response.status}`)
  return JournalSchema.parse(await response.json()).entries
}

function modelRef(
  target: Target,
  request: ControlCase.RequestBody,
): { readonly providerId: string; readonly modelId: string } {
  if (request.catalogueModel !== undefined) return request.catalogueModel
  const ref = target.models[request.model]
  if (ref === undefined) throw new Error(`no model is provisioned for alias ${request.model}`)
  const split = ref.indexOf(":")
  return { providerId: ref.slice(0, split), modelId: ref.slice(split + 1) }
}

type WebuiRequest = ControlCase.RequestBody & {
  readonly webuiTurn?: ControlCase.WebuiTurn | undefined
  readonly toolPreferences?: Readonly<Record<string, boolean>>
  readonly personaName?: string | undefined
  readonly skillNames?: readonly string[]
  readonly declarativePluginNames?: readonly string[]
}

async function sendWebui(request: WebuiRequest, target: Target, scope: RenderScope): Promise<Sent> {
  if (target.webui === null) throw new Error("the WebUI caller is not signed in")
  const model = modelRef(target, request)
  const started = performance.now()
  const result = await sendWebuiTurn(target.webui, {
    ...model,
    maxTokens: target.maxTokens,
    messages: request.messages.map((message) => ({ role: message.role, content: renderText(message.content, scope) })),
    mcpNames: request.mcpServers,
    attachments: turnAttachments(request.messages, scope),
    declaredClient: request.declaredClient,
    toolPreferences: request.toolPreferences,
    ...(request.personaName === undefined ? {} : { personaName: request.personaName }),
    skillNames: request.skillNames,
    declarativePluginNames: request.declarativePluginNames,
    ...(request.systemOverride === undefined ? {} : { systemOverride: renderText(request.systemOverride, scope) }),
    approvalReplies: request.webuiTurn?.approvalReplies ?? [],
  })
  const { facts, ...sent } = result
  return {
    ...sent,
    durationMs: performance.now() - started,
    engine: facts === undefined ? NO_ENGINE_FACTS : { ...NO_ENGINE_FACTS, ...facts },
    embeddings: null,
  }
}

export function engineAgent(
  request: { readonly agent?: string | undefined },
  surfaceAgent: string | null,
  scope: RenderScope,
): string | null {
  return request.agent === undefined ? surfaceAgent : renderText(request.agent, scope)
}

type EngineRequest = ControlCase.RequestBody & {
  readonly agent?: string | undefined
  readonly engineTurn?: ControlCase.EngineTurn | undefined
}

export function signInRefused(refusal: SignInRefusal): Sent {
  return {
    status: refusal.status,
    errorCode: refusal.errorCode,
    reply: "",
    toolCalls: [],
    durationMs: 0,
    engine: { ...NO_ENGINE_FACTS, turnError: refusal.errorCode },
    headers: HeaderCheck.NONE,
    embeddings: null,
  }
}

async function sendEngine(
  request: EngineRequest,
  target: Target,
  scope: RenderScope,
  afterFirstApproval?: AfterApproval,
): Promise<Sent> {
  if (target.engine === null) throw new Error("the engine is not running for this cell")
  if (target.engine.signInRefusal !== undefined) return signInRefused(target.engine.signInRefusal)
  const refused = await refreshBeforeTurn(target.engine)
  const text = request.messages
    .filter((message) => message.role === "user")
    .map((message) => renderText(message.content, scope))
    .join(" ")
  const started = performance.now()
  const options = request.engineTurn
  const result = await runEngineTurn(target.engine, {
    text,
    model: options?.omitModel === true ? null : modelRef(target, request),
    agent: options?.omitAgent === true ? null : engineAgent(request, target.engine.agent, scope),
    variant: options?.variant ?? null,
    approvalReplies: options?.approvalReplies ?? [],
    ...(afterFirstApproval === undefined ? {} : { afterFirstApproval }),
  })
  return {
    status: result.status,
    errorCode: result.errorCode ?? refused?.errorCode ?? null,
    reply: result.reply,
    toolCalls: [],
    durationMs: performance.now() - started,
    engine: {
      tools: result.tools,
      approvals: result.approvals,
      approvalOffers: result.approvalOffers,
      approvalRefusals: result.approvalRefusals,
      secretFindings: result.secretFindings,
      secretBlocked: result.secretBlocked,
      turnError: result.errorCode,
      problems: result.problems,
    },
    headers: HeaderCheck.NONE,
    embeddings: null,
  }
}

function send(
  request: WebuiRequest & EngineRequest,
  target: Target,
  scope: RenderScope,
  afterFirstApproval?: AfterApproval,
): Promise<Sent> {
  if (target.surface === "webui") return sendWebui(request, target, scope)
  if (target.surface === "engine") return sendEngine(request, target, scope, afterFirstApproval)
  return sendIntegration(request, target, scope)
}

export function priorPlan(request: ControlCase.ChatRequest): {
  readonly body: EngineRequest
  readonly expected: readonly number[] | null
}[] {
  const before = request.before.flatMap((item) =>
    Array.from({ length: item.times }, () => ({
      body: { ...item, agent: request.agent },
      expected: item.expectStatus,
    })),
  )
  const repeats = Array.from({ length: request.repeat - 1 }, () => ({ body: request, expected: null }))
  return [...before, ...repeats]
}

async function sendPrior(request: ControlCase.ChatRequest, target: Target, scope: RenderScope): Promise<PriorSend[]> {
  const sent: PriorSend[] = []
  for (const item of priorPlan(request)) {
    const outcome = await send(item.body, target, scope)
    sent.push({ status: outcome.status, errorCode: outcome.errorCode, expected: item.expected })
  }
  return sent
}

function stepContext(
  client: ConsoleClient,
  hooks: CaseHooks,
  scope: RenderScope,
  principals: Principals | null,
): StepContext {
  return {
    owner: client,
    consoleUrl: hooks.consoleUrl,
    cell: hooks.cell,
    scope,
    principals,
    audit: hooks.audit,
    ownerAppToken: hooks.ownerAppToken,
    refresh: hooks.refresh,
    clock: hooks.clock,
    sleep: (ms) => Bun.sleep(ms),
    engine: null,
    gateway: null,
    bot: null,
    deactivateLicence: hooks.deactivateLicence ?? null,
    communityLicence: hooks.communityLicence ?? null,
    deviceRoutes: hooks.deviceRoutes ?? null,
    rotateRecoveryKey: hooks.rotateRecoveryKey ?? null,
  }
}

export function bindFakes(
  spec: ControlCase.Case,
  fakes: FakeTargets,
  scope: RenderScope,
  target: Pick<Target, "upstreamUrl">,
): void {
  bind(scope, "fake", "upstream.openai", `${target.upstreamUrl}/openai/v1`)
  if (fakes.web !== null) bind(scope, "fake", "web", fakes.web.base)
  if (fakes.idp !== null) bind(scope, "fake", "idp", fakes.idp.base)
  if (spec.mcp === undefined || fakes.mcp === null) return
  for (const name of Object.keys(spec.mcp.servers)) bind(scope, "fake", `mcp.${name}`, `${fakes.mcp.base}/mcp/${name}`)
  bindSecret(scope, "fake", "mcpSecret", fakes.mcpSecret)
}

async function loadFakes(spec: ControlCase.Case, fakes: FakeTargets, scope: RenderScope): Promise<void> {
  if (spec.mcp !== undefined) {
    if (fakes.mcp === null) throw new Error("the case scripts a fake MCP server but none is running")
    await loadFake(fakes.mcp, renderValue(spec.mcp, scope), "MCP server")
  }
  if (spec.web !== undefined) {
    if (fakes.web === null) throw new Error("the case scripts a fake web host but none is running")
    await loadFake(fakes.web, renderValue(spec.web, scope), "web host")
  }
  if (spec.idp !== undefined) {
    if (fakes.idp === null) throw new Error("the case scripts a fake identity provider but none is running")
    await loadFake(fakes.idp, renderValue(spec.idp, scope), "identity provider")
  }
}

export function renderedIdpUsers(
  spec: Pick<ControlCase.Case, "idp">,
  scope: RenderScope,
): Readonly<Record<string, FakeIdpScript.User>> {
  return spec.idp === undefined ? {} : FakeIdpScript.Script.parse(renderValue(spec.idp, scope)).users
}

async function prepareProvider(spec: ControlCase.Case, target: Target, scope: RenderScope): Promise<string[]> {
  const reset = await control(target, "reset", { method: "POST" })
  if (reset.status !== 204) return [`the provider journal could not be reset (${reset.status})`]
  if (!target.scripted) return []
  const script = renderValue(spec.script, scope)
  const loaded = await control(target, "script", { method: "POST", body: JSON.stringify(script) })
  return loaded.status === 204 ? [] : [`the fake provider refused the script (${loaded.status})`]
}

function caught(prefix: string): (error: unknown) => string[] {
  return (error) => [`${prefix}: ${error instanceof Error ? error.message : String(error)}`]
}

export async function restoreDeviceRoutes(hooks: Pick<CaseHooks, "deviceRoutes">): Promise<string[]> {
  if (hooks.deviceRoutes === undefined) return []
  return hooks
    .deviceRoutes("up")
    .then(() => [], caught("the console device routes could not be brought back before the teardown"))
}

export async function restoreLicenceFirst(hooks: Pick<CaseHooks, "restoreLicence">): Promise<string[]> {
  if (hooks.restoreLicence === undefined) return []
  return hooks.restoreLicence().then(() => [], caught("the cell licence could not be restored before the teardown"))
}

export async function executeCase(input: {
  readonly client: ConsoleClient
  readonly spec: ControlCase.Case
  readonly expectation: ControlCase.Expectation
  readonly target: Target
  readonly hooks: CaseHooks
}): Promise<CaseRun> {
  const { client, spec, expectation, target, hooks } = input
  const scope = newScope(target.models)
  for (const [name, value] of Object.entries(target.presets)) scope.captures.set(name, value)
  if (target.ownerPassword !== undefined) bindSecret(scope, "owner", "password", target.ownerPassword)
  if (target.surface === "engine" && hooks.engineRoot !== undefined) bind(scope, "engine", "root", hooks.engineRoot)
  bindFakes(spec, hooks.fakes, scope, target)
  const prepared = await prepareProvider(spec, target, scope).catch(caught("the fake provider could not be prepared"))
  if (prepared.length > 0) return { failures: prepared, outcome: null }
  const principals =
    Object.keys(spec.principals).length === 0
      ? null
      : new Principals(client, hooks.consoleUrl, target.controlToken, spec.id, scope, hooks.fakes.idp)
  const context = stepContext(client, hooks, scope, principals)
  const result = await attempt({ spec, expectation, target, scope, hooks, context, principals })
  const routes = await restoreDeviceRoutes(hooks)
  const restored = [...routes, ...(await restoreLicenceFirst(hooks))]
  const teardown = await runSteps(spec.teardown, context).catch(caught("teardown failed"))
  const released = await hooks.release().catch(caught("releasing the case callers failed"))
  const cleaned = principals === null ? [] : await principals.cleanup().catch(caught("principal cleanup failed"))
  const failures = [
    ...result.failures,
    ...restored,
    ...teardown.map((failure) => `teardown: ${failure}`),
    ...[...released, ...cleaned].map((failure) => `cleanup: ${failure}`),
  ]
  hooks.ownerSecrets().forEach((value, index) => rememberSecret(scope, `owner:token.${index}`, value))
  return { ...result, failures: failures.map((failure) => redactForReport(failure, scope)) }
}

type Attempt = {
  readonly spec: ControlCase.Case
  readonly expectation: ControlCase.Expectation
  readonly target: Target
  readonly scope: RenderScope
  readonly hooks: CaseHooks
  readonly context: StepContext
  readonly principals: Principals | null
}

function principalTargets(input: Attempt): (principal: string) => Promise<Target> {
  const signedIn = new Map<string, Promise<Target>>()
  return (principal) => {
    if (input.principals === null) throw new Error(`the case acts as ${principal} but declares no principals`)
    const existing = signedIn.get(principal)
    if (existing !== undefined) return existing
    const started = input.hooks.actAs(input.target, principal, input.principals)
    signedIn.set(principal, started)
    return started
  }
}

export async function ownerCaller(target: Pick<Target, "webui" | "ownerWebui">): Promise<WebuiCaller | null> {
  return target.ownerWebui === undefined ? target.webui : target.ownerWebui()
}

export function webuiGateway(
  target: Pick<Target, "surface" | "webui" | "ownerWebui">,
  targets: (principal: string) => Promise<Pick<Target, "webui">>,
): GatewayCaller | null {
  const surface = target.surface
  if (surface !== "webui" && surface !== "engine") return null
  return async (as, method, path, body) => {
    if (surface === "engine" && as !== ControlCase.OWNER)
      throw new Error("an engine case reads the gateway as the owner only")
    const caller = as === ControlCase.OWNER ? await ownerCaller(target) : (await targets(as)).webui
    if (caller === null) throw new Error(`no WebUI caller is signed in as ${as}`)
    return callGateway(caller, method, path, body)
  }
}

function integrationGateway(input: Attempt): KeyGatewayCaller | null {
  if (input.target.surface !== "integration") return null
  return (key, method, path, body) => {
    const token = key === "default" ? input.target.defaultKey : renderText(`{{capture:${key}}}`, input.scope)
    return callGatewayWithKey(input.target.gatewayUrl, token, method, path, body)
  }
}

function actsAsPrincipal(
  input: Attempt,
  request: ControlCase.ChatRequest,
): input is Attempt & { principals: Principals } {
  return request.as !== ControlCase.OWNER && input.principals !== null && input.target.surface !== "engine"
}

async function callerBeforeSteps(
  input: Attempt,
  targets: (principal: string) => Promise<Target>,
): Promise<Target | null> {
  const request = input.spec.request
  if (request === undefined || request.signIn !== "before-steps") return null
  if (!ControlCase.isChatSurface(input.target.surface) || !actsAsPrincipal(input, request)) return null
  return targets(request.as)
}

async function chatOutcome(
  input: Attempt,
  request: ControlCase.ChatRequest,
  early: Target | null,
  targets: (principal: string) => Promise<Target>,
): Promise<Outcome> {
  const acting = early ?? (actsAsPrincipal(input, request) ? await targets(request.as) : input.target)
  const prior = await sendPrior(request, acting, input.scope)
  const sent = await send(request, acting, input.scope, stepsAfterApproval(request, input.context))
  return { ...sent, prior, upstream: await journal(input.target) }
}

export function stepsAfterApproval(request: ControlCase.ChatRequest, context: StepContext): AfterApproval | undefined {
  const steps = request.engineTurn?.stepsAfterFirstApproval ?? []
  if (steps.length === 0) return undefined
  return () => runSteps(steps, context)
}

async function journals(spec: ControlCase.Case, fakes: FakeTargets): Promise<FakeJournals> {
  if (spec.mcp === undefined && spec.web === undefined) return NO_FAKE_JOURNALS
  return readJournals({
    mcp: spec.mcp === undefined ? null : fakes.mcp,
    web: spec.web === undefined ? null : fakes.web,
  })
}

async function engineReady(input: Attempt): Promise<Attempt> {
  if (input.target.surface !== "engine") return input
  const engine = await input.hooks.engineFor(input.spec.request?.as ?? ControlCase.OWNER, input.principals)
  return {
    ...input,
    target: { ...input.target, engine },
    context: {
      ...input.context,
      engine: (call) => callEngineStep(engine, call),
      engineFile: async (path) => readProfileFile(engine.workspace, path),
      engineFileChange: async (step) => changeEngineFile(step, engine.workspace),
    },
  }
}

export function adoptBotSession(session: BotSession, scope: RenderScope): void {
  for (const [name, value] of Object.entries(session.captures)) scope.captures.set(name, value)
  for (const secret of session.secrets) rememberSecret(scope, `bot:${secret.name}`, secret.value)
}

async function botReady(input: Attempt): Promise<{ readonly input: Attempt; readonly session: BotSession | null }> {
  if (input.target.surface !== "bot") return { input, session: null }
  const session = await input.hooks.botSession(renderValue(input.spec.bot, input.scope))
  adoptBotSession(session, input.scope)
  return { input: { ...input, context: { ...input.context, bot: session.act } }, session }
}

async function stopBot(session: BotSession | null): Promise<string[]> {
  if (session === null) return []
  const stopped = await session.stop().catch(caught("stopping the bot host failed"))
  return stopped.map((failure) => `bot host: ${failure}`)
}

async function afterSetup(input: Attempt): Promise<CaseRun> {
  const { spec, expectation, target, scope, hooks } = input
  const engined = await engineReady(input)
  const targets = principalTargets(engined)
  const ready = {
    ...engined,
    context: {
      ...engined.context,
      gateway: webuiGateway(engined.target, targets),
      keyGateway: integrationGateway(engined),
    },
  }
  const early = await callerBeforeSteps(ready, targets)
  const stepFailures = await runSteps(spec.steps, ready.context)
  if (stepFailures.length > 0) return { failures: stepFailures, outcome: null }
  const chat = ControlCase.isChatSurface(target.surface) && spec.request !== undefined
  const workspace = ready.target.engine?.workspace ?? null
  if (workspace !== null) clearEngineFiles(expectation.engineFiles, workspace)
  const outcome = chat && spec.request !== undefined ? await chatOutcome(ready, spec.request, early, targets) : null
  const fakeChecks = fakeFailures(expectation, await journals(spec, hooks.fakes))
  const fileChecks =
    workspace === null || expectation.engineFiles.length === 0
      ? []
      : engineFileFailures(expectation.engineFiles, workspace, (text) => renderText(text, scope))
  const unchecked = ControlCase.isChatSurface(target.surface) && spec.request === undefined
  const checked =
    outcome !== null
      ? checkExpectation(expectation, outcome, scope)
      : unchecked
        ? [...uncheckedWithoutRequest(expectation), ...journalFailures(expectation, await journal(ready.target), scope)]
        : []
  return { failures: [...checked, ...fakeChecks, ...fileChecks], outcome }
}

async function attempt(input: Attempt): Promise<CaseRun> {
  const { spec, scope, hooks, context, principals } = input
  try {
    await loadFakes(spec, hooks.fakes, scope)
    if (principals !== null) await principals.createAll(spec.principals, renderedIdpUsers(spec, scope))
    const setupFailures = await runSteps(spec.setup, context)
    if (setupFailures.length > 0) return { failures: setupFailures, outcome: null }
    const bot = await botReady(input)
    const run = await afterSetup(bot.input).catch((error: unknown) => ({
      failures: [`the case could not run: ${error instanceof Error ? error.message : String(error)}`],
      outcome: null,
    }))
    const stopped = await stopBot(bot.session)
    return { failures: [...run.failures, ...stopped], outcome: run.outcome }
  } catch (error) {
    return {
      failures: [`the case could not run: ${error instanceof Error ? error.message : String(error)}`],
      outcome: null,
    }
  }
}
