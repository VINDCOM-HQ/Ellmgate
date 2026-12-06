import { z } from "zod"
import { Control } from "../catalogue/schema"
import { FakeIdpScript, FakeScript } from "../fakes/schema"
import { Duration } from "./duration"
import { Fixture } from "./fixtures"
import { HeaderCheck } from "./header-check"

export namespace ControlCase {
  export const Lane = z.enum(["deterministic", "live"])
  export type Lane = z.infer<typeof Lane>

  export const Provider = z.enum(["openai", "anthropic"])
  export type Provider = z.infer<typeof Provider>

  export const Surface = z.enum(["integration", "webui", "engine", "console-api", "bot"])
  export type Surface = z.infer<typeof Surface>

  export const CHAT_SURFACES: readonly Surface[] = ["integration", "webui", "engine"]

  export function isChatSurface(surface: Surface): boolean {
    return CHAT_SURFACES.includes(surface)
  }

  export const ToolFailure = z.enum(["permission_denied", "policy_denied", "permission_rejected", "error"])

  export const ModelAlias = z.enum(["primary", "advisor", "thinking"])
  export type ModelAlias = z.infer<typeof ModelAlias>

  const Identifier = z.string().regex(/^[a-zA-Z][a-zA-Z0-9]*$/)

  const BodyPath = z.string().regex(/^[a-zA-Z0-9_.]+$/)

  export const Capture = z.strictObject({
    as: Identifier,
    from: BodyPath,
    where: z
      .strictObject({
        in: BodyPath,
        matches: z
          .record(z.string().min(1), z.unknown())
          .refine((fields) => Object.keys(fields).length > 0, { message: "where.matches needs a field" }),
      })
      .optional(),
  })
  export type Capture = z.infer<typeof Capture>

  export const OWNER = "owner"
  export const ANONYMOUS = "anonymous"
  const Caller = z.union([z.literal(OWNER), z.literal(ANONYMOUS), Identifier])

  const JsonPath = z.string().regex(/^[a-zA-Z0-9_]+(\.[a-zA-Z0-9_]+)*$/)

  export const BodyCheck = z
    .strictObject({
      path: JsonPath,
      equals: z.unknown().optional(),
      exists: z.boolean().optional(),
      includes: z.string().min(1).optional(),
      length: z.number().int().min(0).optional(),
      contains: z.record(z.string(), z.unknown()).optional(),
      lacks: z.record(z.string(), z.unknown()).optional(),
    })
    .refine(
      (check) =>
        [check.equals, check.exists, check.includes, check.length, check.contains, check.lacks].filter(
          (item) => item !== undefined,
        ).length === 1,
      { message: "a body check states exactly one of equals, exists, includes, length, contains or lacks" },
    )
  export type BodyCheck = z.infer<typeof BodyCheck>

  export const AuditCheck = z.strictObject({
    action: z.string().min(1).optional(),
    resource: z.string().min(1).optional(),
    resourceId: z.string().min(1).optional(),
    actor: Caller.optional(),
    detailsInclude: z.record(z.string(), z.unknown()).default({}),
    absent: z.boolean().default(false),
  })
  export type AuditCheck = z.infer<typeof AuditCheck>

  export const STEP_HEADER_ALLOWLIST = ["Idempotency-Key", "If-None-Match", "Prefer", "Accept-Language"] as const

  export const MAX_POLL_MS = 120_000

  export const Until = z.strictObject({
    timeoutMs: z.number().int().min(1).max(MAX_POLL_MS),
    intervalMs: z.number().int().min(100).max(10_000).default(1000),
  })
  export type Until = z.infer<typeof Until>

  export const ConsoleStep = z.strictObject({
    as: Caller.default(OWNER),
    auth: z.enum(["session", "bearer"]).default("session"),
    csrf: z.boolean().default(true),
    method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]),
    path: z.string().regex(/^\/api\/(v1|oidc)\/[a-zA-Z0-9_\-/{}:.?=&%]+$/),
    body: z.unknown().optional(),
    ifMatch: z.string().min(1).optional(),
    headers: z.partialRecord(z.enum(STEP_HEADER_ALLOWLIST), z.string().regex(/^[\x20-\x7e]{1,200}$/)).default({}),
    until: Until.optional(),
    capture: z.array(Capture).default([]),
    expectStatus: z.array(z.number().int().min(100).max(599)).default([200, 201, 204]),
    expectErrorCode: z.string().min(1).optional(),
    expectBody: z.array(BodyCheck).default([]),
    expectAudit: z.array(AuditCheck).default([]),
    expectHeaders: z.array(HeaderCheck.Schema).default([]),
    cells: z.array(z.string().min(1)).min(1).optional(),
  })
  export type ConsoleStep = z.infer<typeof ConsoleStep>

  export const RefreshStep = z.strictObject({
    refresh: z.enum(["engine", "gateway", "engine-restart"]),
    cells: z.array(z.string().min(1)).min(1).optional(),
  })
  export type RefreshStep = z.infer<typeof RefreshStep>

  export const SetupRefreshStep = z.strictObject({
    refresh: z.literal("gateway"),
    cells: z.array(z.string().min(1)).min(1).optional(),
  })
  export const SetupStep = z.union([ConsoleStep, SetupRefreshStep])
  export type SetupStep = z.infer<typeof SetupStep>

  export const MAX_WAIT_MS = 65_000

  export const WaitStep = z.strictObject({
    waitMs: z.number().int().min(1).max(MAX_WAIT_MS),
    reason: z.string().min(10),
    cells: z.array(z.string().min(1)).min(1).optional(),
  })
  export type WaitStep = z.infer<typeof WaitStep>

  export const ENGINE_STEP_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const

  export const ENGINE_STEP_PATH =
    /^\/api\/v1\/([a-z0-9/_-]|\{\{capture:[a-zA-Z][a-zA-Z0-9]*\}\})+(\?[a-zA-Z0-9_=&%.-]+)?$/

  const BODYLESS_ENGINE_METHODS: readonly string[] = ["GET", "DELETE"]

  export const EngineStep = z
    .strictObject({
      engine: z.enum(ENGINE_STEP_METHODS),
      path: z.string().regex(ENGINE_STEP_PATH),
      body: z.unknown().optional(),
      until: Until.optional(),
      capture: z.array(Capture).default([]),
      expectStatus: z.array(z.number().int().min(100).max(599)).default([200]),
      expectErrorCode: z.string().min(1).optional(),
      expectBody: z.array(BodyCheck).default([]),
      cells: z.array(z.string().min(1)).min(1).optional(),
    })
    .refine((step) => step.body === undefined || !BODYLESS_ENGINE_METHODS.includes(step.engine), {
      message: "an engine GET or DELETE step sends no body",
      path: ["body"],
    })
  export type EngineStep = z.infer<typeof EngineStep>

  const PROFILE_FILE = /^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/

  const EngineProfileFile = z
    .string()
    .max(200)
    .regex(PROFILE_FILE)
    .refine((path) => path.split("/").every((part) => part !== "." && part !== ".."), {
      message: "an engine profile path may not hold . or .. segments",
    })

  export const JsonSet = z.strictObject({
    path: z.string().regex(/^[A-Za-z0-9_]+(\.[A-Za-z0-9_]+){0,7}$/),
    value: z.unknown(),
  })
  export type JsonSet = z.infer<typeof JsonSet>

  export const EngineFileStep = z
    .strictObject({
      engineFile: EngineProfileFile,
      includes: z.array(z.string().min(1)).max(16).default([]),
      excludes: z.array(z.string().min(1)).max(16).default([]),
      remove: z.literal(true).optional(),
      jsonSet: z.array(JsonSet).min(1).max(8).optional(),
      reason: z.string().min(10).optional(),
      cells: z.array(z.string().min(1)).min(1).optional(),
    })
    .refine((step) => step.remove === undefined || step.jsonSet === undefined, {
      message: "an engine file step either removes the file or sets JSON fields in it, not both",
    })
    .refine((step) => (step.remove === undefined && step.jsonSet === undefined) || step.reason !== undefined, {
      message: "an engine file step that changes the file needs a reason",
    })
  export type EngineFileStep = z.infer<typeof EngineFileStep>

  export const EngineFileCheck = z.strictObject({
    path: EngineProfileFile,
    exists: z.boolean(),
    includes: z.string().min(1).optional(),
  })
  export type EngineFileCheck = z.infer<typeof EngineFileCheck>

  export const Platform = z.enum(["win32", "linux", "darwin"])
  export type Platform = z.infer<typeof Platform>

  export const Need = z.enum(["sandbox", "sandbox-loopback-filter", "machine-scope"])
  export type Need = z.infer<typeof Need>

  export const ClockStep = z.strictObject({
    clock: z.strictObject({ advance: Duration }),
    reason: z.string().min(10),
    cells: z.array(z.string().min(1)).min(1).optional(),
  })
  export type ClockStep = z.infer<typeof ClockStep>

  export const RECOVERY_KID_CAPTURE = "recoveryKid"

  export const RecoveryKeyStep = z.strictObject({
    recoveryKey: z.literal("rotate"),
    reason: z.string().min(10),
    cells: z.array(z.string().min(1)).min(1).optional(),
  })
  export type RecoveryKeyStep = z.infer<typeof RecoveryKeyStep>

  export const ConsoleDeviceRoutesStep = z.strictObject({
    consoleDeviceRoutes: z.enum(["down", "up"]),
    reason: z.string().min(10),
    cells: z.array(z.string().min(1)).min(1).optional(),
  })
  export type ConsoleDeviceRoutesStep = z.infer<typeof ConsoleDeviceRoutesStep>

  export const LicenceStep = z.strictObject({
    licence: z.enum(["deactivate", "community"]),
    reason: z.string().min(10),
    cells: z.array(z.string().min(1)).min(1).optional(),
  })
  export type LicenceStep = z.infer<typeof LicenceStep>

  export const FORM_ACTION_PATH = /^\/(wiki(\/[a-z0-9_-]+)*|license)\?\/[a-zA-Z]+$/

  export const LICENCE_FORM_PAGE = "/license?/"

  export const FormStep = z.strictObject({
    as: z.union([z.literal(OWNER), Identifier]).default(OWNER),
    form: z.string().regex(FORM_ACTION_PATH),
    fields: z.record(z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]*$/), z.string().max(4000)).default({}),
    expectType: z.enum(["success", "failure", "redirect", "error"]).default("success"),
    expectStatus: z.array(z.number().int().min(100).max(599)).optional(),
    expectDataIncludes: z.array(z.string().min(1)).default([]),
    expectAudit: z.array(AuditCheck).default([]),
    cells: z.array(z.string().min(1)).min(1).optional(),
  })
  export type FormStep = z.infer<typeof FormStep>

  export const GatewayStep = z.strictObject({
    gateway: z.enum(["GET", "POST", "PUT"]),
    as: z.union([z.literal(OWNER), Identifier]).default(OWNER),
    key: z.union([z.literal("default"), Identifier]).optional(),
    path: z.string().regex(/^\/(api\/)?v1\/[a-zA-Z0-9_\-/{}:.?=&%+]+$/),
    body: z.unknown().optional(),
    until: Until.optional(),
    capture: z.array(Capture).default([]),
    expectStatus: z.array(z.number().int().min(100).max(599)).default([200]),
    expectErrorCode: z.string().min(1).optional(),
    expectBody: z.array(BodyCheck).default([]),
    cells: z.array(z.string().min(1)).min(1).optional(),
  })
  export type GatewayStep = z.infer<typeof GatewayStep>

  export const BOT_ACTION = /^[a-z][a-z-]{1,31}$/

  export const BotStep = z.strictObject({
    bot: z.string().regex(BOT_ACTION),
    with: z.record(z.string().regex(/^[a-zA-Z][a-zA-Z0-9]*$/), z.unknown()).default({}),
    expectAudit: z.array(AuditCheck).default([]),
    cells: z.array(z.string().min(1)).min(1).optional(),
  })
  export type BotStep = z.infer<typeof BotStep>

  export const BotBlock = z.record(z.string().regex(/^[a-zA-Z][a-zA-Z0-9]*$/), z.unknown())
  export type BotBlock = z.infer<typeof BotBlock>

  export const Step = z.union([
    ConsoleStep,
    EngineStep,
    EngineFileStep,
    FormStep,
    GatewayStep,
    BotStep,
    RefreshStep,
    WaitStep,
    ClockStep,
    LicenceStep,
    ConsoleDeviceRoutesStep,
    RecoveryKeyStep,
  ])
  export type Step = z.infer<typeof Step>

  export function isFormStep(step: Step): step is FormStep {
    return "form" in step
  }

  export function isGatewayStep(step: Step): step is GatewayStep {
    return "gateway" in step
  }

  export function isClockStep(step: Step): step is ClockStep {
    return "clock" in step
  }

  export function isRecoveryKeyStep(step: Step): step is RecoveryKeyStep {
    return "recoveryKey" in step
  }

  export function isConsoleDeviceRoutesStep(step: Step): step is ConsoleDeviceRoutesStep {
    return "consoleDeviceRoutes" in step
  }

  export function isLicenceStep(step: Step): step is LicenceStep {
    return "licence" in step
  }

  export function isLicenceFormStep(step: Step): step is FormStep {
    return isFormStep(step) && step.form.startsWith(LICENCE_FORM_PAGE)
  }

  export function changesLicence(step: Step): boolean {
    return isLicenceStep(step) || isLicenceFormStep(step)
  }

  export function isConsoleStep(step: Step): step is ConsoleStep {
    return "method" in step
  }

  export function isEngineStep(step: Step): step is EngineStep {
    return "engine" in step
  }

  export function isEngineFileStep(step: Step): step is EngineFileStep {
    return "engineFile" in step
  }

  export function isBotStep(step: Step): step is BotStep {
    return "bot" in step
  }

  export const ENGINE_ENV_ALLOWLIST = ["ELLMGATE_SHADOW_AI_FIRST_SCAN_SECONDS"] as const

  const ProfilePath = z
    .string()
    .min(1)
    .max(200)
    .regex(/^[A-Za-z0-9._-]+(\/[A-Za-z0-9._ -]+)*$/)
    .refine((path) => path.split("/").every((part) => part !== "." && part !== ".."), {
      message: "an engine profile path may not hold . or .. segments",
    })

  export const EngineProfile = z.strictObject({
    files: z
      .array(z.strictObject({ path: ProfilePath, content: z.string().max(65_536).default("") }))
      .max(64)
      .default([]),
    pathDirs: z.array(ProfilePath).max(8).default([]),
    env: z.partialRecord(z.enum(ENGINE_ENV_ALLOWLIST), z.string().regex(/^[A-Za-z0-9._:-]{1,64}$/)).default({}),
    localConfig: z.record(z.string(), z.unknown()).optional(),
    permissionOverride: z.record(z.string(), z.unknown()).optional(),
  })
  export type EngineProfile = z.infer<typeof EngineProfile>

  export const PrincipalRole = z.strictObject({
    name: z.string().min(1).max(80),
    permissions: z.record(z.string().regex(/^[a-z][a-z0-9_]*$/), z.boolean()).default({}),
  })
  export type PrincipalRole = z.infer<typeof PrincipalRole>

  export const LocalPrincipal = z.strictObject({
    roles: z.array(PrincipalRole).max(8).default([]),
    department: z.strictObject({ name: z.string().min(1).max(80) }).optional(),
  })
  export type LocalPrincipal = z.infer<typeof LocalPrincipal>

  const ClientId = z.string().regex(/^[!-~]{1,256}$/)

  export const IDP_WEBUI_CLIENT_ID = "conformance-webui"
  export const IDP_WEBUI_AUDIENCE = "conformance-api"
  export const IDP_AGENT_CLIENT_ID = "conformance-agent"

  export const IdpPrincipal = z.strictObject({
    idp: z.strictObject({
      user: FakeIdpScript.UserName,
      webuiClientId: ClientId.default(IDP_WEBUI_CLIENT_ID),
      webuiAudience: ClientId.default(IDP_WEBUI_AUDIENCE),
      agentClientId: ClientId.default(IDP_AGENT_CLIENT_ID),
    }),
  })
  export type IdpPrincipal = z.infer<typeof IdpPrincipal>

  export const Principal = z.union([IdpPrincipal, LocalPrincipal])
  export type Principal = z.infer<typeof Principal>

  export function isIdpPrincipal(principal: Principal): principal is IdpPrincipal {
    return "idp" in principal
  }

  export const ToolCall = z.strictObject({
    name: z.string().min(1),
    arguments: z.record(z.string(), z.unknown()),
  })
  export type ToolCall = z.infer<typeof ToolCall>

  export const ScriptedReply = z.strictObject({
    model: ModelAlias.optional(),
    match: z.string().min(1).optional(),
    repeat: z.boolean().default(false),
    text: z.string().default(""),
    toolCalls: z.array(ToolCall).default([]),
    chunkSize: z.number().int().min(1).max(4096).optional(),
    status: z.number().int().min(400).max(599).optional(),
    delayMs: z.number().int().min(0).max(30_000).default(0),
    usage: z.strictObject({ input: z.number().int().min(0), output: z.number().int().min(0) }).optional(),
  })
  export type ScriptedReply = z.infer<typeof ScriptedReply>

  export const InlineAttachment = z.strictObject({
    fixture: Fixture.Schema,
    filename: z
      .string()
      .regex(/^[A-Za-z0-9._ -]{1,100}$/)
      .optional(),
    mimeType: z
      .string()
      .regex(/^[a-z]+\/[a-z0-9.+-]{1,80}$/)
      .optional(),
  })
  export type InlineAttachment = z.infer<typeof InlineAttachment>

  export const RemoteImage = z.strictObject({
    url: z
      .string()
      .max(2048)
      .regex(/^https?:\/\/[^\s]+$/),
  })
  export type RemoteImage = z.infer<typeof RemoteImage>

  export const Attachment = z.union([InlineAttachment, RemoteImage])
  export type Attachment = z.infer<typeof Attachment>

  export function isRemoteImage(attachment: Attachment): attachment is RemoteImage {
    return "url" in attachment
  }

  export const Message = z.strictObject({
    role: z.enum(["system", "user", "assistant"]),
    content: z.string().min(1),
    attachments: z.array(Attachment).max(8).default([]),
  })
  export type Message = z.infer<typeof Message>

  export const ToolDefinition = z.strictObject({
    name: z.string().min(1),
    description: z.string().min(1),
    parameters: z.record(z.string(), z.unknown()),
  })

  export const RequestKind = z.enum(["chat", "embeddings", "responses"])
  export type RequestKind = z.infer<typeof RequestKind>

  export const MAX_REPEAT = 50

  export const WEBUI_DECLARED_CLIENTS = ["webui", "tui", "desktop", "vscode"] as const

  const CatalogueModelPart = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/)

  export const CatalogueModel = z.strictObject({ providerId: CatalogueModelPart, modelId: CatalogueModelPart })
  export type CatalogueModel = z.infer<typeof CatalogueModel>

  const RequestFields = {
    kind: RequestKind.default("chat"),
    key: z.union([z.literal("default"), Identifier]).default("default"),
    model: ModelAlias.default("primary"),
    catalogueModel: CatalogueModel.optional(),
    stream: z.boolean().default(false),
    messages: z.array(Message).default([]),
    input: z.array(z.string().min(1).max(8192)).max(64).default([]),
    tools: z.array(ToolDefinition).default([]),
    mcpServers: z.array(z.string().min(1)).max(8).default([]),
    declaredClient: z.enum(WEBUI_DECLARED_CLIENTS).default("webui"),
    omitMaxTokens: z.boolean().default(false),
    systemOverride: z.string().min(1).max(8192).optional(),
  }

  export const RequestBody = z.strictObject(RequestFields)
  export type RequestBody = z.infer<typeof RequestBody>

  export const PriorRequest = z.strictObject({
    ...RequestFields,
    times: z.number().int().min(1).max(MAX_REPEAT).default(1),
    expectStatus: z.array(z.number().int().min(100).max(599)).min(1).default([200]),
  })
  export type PriorRequest = z.infer<typeof PriorRequest>

  export const SIGN_IN_TIMES = ["after-steps", "before-steps"] as const

  export const ApprovalReply = z.enum(["deny", "once", "always"])
  export type ApprovalReply = z.infer<typeof ApprovalReply>

  export const EngineTurn = z.strictObject({
    omitModel: z.boolean().default(false),
    omitAgent: z.boolean().default(false),
    variant: z
      .string()
      .regex(/^[a-z]{1,16}$/)
      .optional(),
    approvalReplies: z.array(ApprovalReply).max(10).default([]),
    stepsAfterFirstApproval: z
      .array(z.union([ConsoleStep, RefreshStep]))
      .max(10)
      .default([]),
  })
  export type EngineTurn = z.infer<typeof EngineTurn>

  export const WebuiTurn = z.strictObject({
    approvalReplies: z.array(ApprovalReply).max(10).default([]),
  })
  export type WebuiTurn = z.infer<typeof WebuiTurn>

  export const ChatRequest = z.strictObject({
    as: z.union([z.literal(OWNER), Identifier]).default(OWNER),
    toolPreferences: z.record(z.string().regex(/^[a-z][a-z0-9_]{0,63}$/), z.boolean()).default({}),
    personaName: z
      .string()
      .regex(/^[a-z0-9][a-z0-9-]{0,159}$/)
      .optional(),
    skillNames: z
      .array(z.string().regex(/^[A-Za-z0-9_-]{1,128}$/))
      .max(16)
      .default([]),
    declarativePluginNames: z
      .array(z.string().regex(/^[a-z0-9][a-z0-9-]{0,127}$/))
      .max(16)
      .default([]),
    signIn: z.enum(SIGN_IN_TIMES).default("after-steps"),
    agent: z.string().min(1).max(160).optional(),
    engineTurn: EngineTurn.optional(),
    webuiTurn: WebuiTurn.optional(),
    ...RequestFields,
    repeat: z.number().int().min(1).max(MAX_REPEAT).default(1),
    before: z.array(PriorRequest).max(10).default([]),
  })
  export type ChatRequest = z.infer<typeof ChatRequest>

  export const McpCallCheck = z.strictObject({
    method: z.string().min(1).default("tools/call"),
    tool: z.string().min(1).optional(),
    server: z.string().min(1).optional(),
    authorised: z.boolean().optional(),
    times: z.number().int().min(0).optional(),
    argumentsInclude: z.array(z.string().min(1)).default([]),
  })
  export type McpCallCheck = z.infer<typeof McpCallCheck>

  export const WebRequestCheck = z.strictObject({
    host: z.string().min(1),
    kind: z.enum(["search", "page"]).optional(),
    path: z.string().min(1).optional(),
    times: z.number().int().min(0).optional(),
  })
  export type WebRequestCheck = z.infer<typeof WebRequestCheck>

  export const Expectation = z.strictObject({
    status: z.array(z.number().int().min(100).max(599)).min(1).optional(),
    errorCode: z.union([z.string().min(1), z.array(z.string().min(1)).min(2).max(4)]).optional(),
    replyIncludes: z.array(z.string().min(1)).default([]),
    replyExcludes: z.array(z.string().min(1)).default([]),
    toolCalls: z.number().int().min(0).optional(),
    toolCallsExclude: z.array(z.string().min(1)).default([]),
    upstreamRequests: z.number().int().min(0).optional(),
    upstreamIncludes: z.array(z.string().min(1)).default([]),
    upstreamExcludes: z.array(z.string().min(1)).default([]),
    toolsFailed: z.array(z.strictObject({ name: z.string().min(1), failure: ToolFailure })).default([]),
    toolsSucceeded: z.array(z.string().min(1)).default([]),
    toolsNeverRun: z.array(z.string().min(1)).default([]),
    approvalsRequested: z.number().int().min(0).optional(),
    approvalOffers: z
      .array(
        z.strictObject({
          sessionApproval: z.boolean().optional(),
          alwaysPatterns: z.array(z.string().min(1)).max(32).optional(),
        }),
      )
      .max(10)
      .optional(),
    approvalRefusals: z.array(z.string().min(1)).max(10).optional(),
    secretBlocked: z.boolean().optional(),
    secretDetected: z.boolean().optional(),
    secretFindingKinds: z.array(z.string().min(1)).max(10).default([]),
    mcpCalls: z.array(McpCallCheck).default([]),
    webRequests: z.array(WebRequestCheck).default([]),
    expectHeaders: z.array(HeaderCheck.Schema).default([]),
    priorStatuses: z
      .array(z.number().int().min(100).max(599))
      .max(MAX_REPEAT * 11)
      .optional(),
    embeddings: z.number().int().min(0).optional(),
    engineFiles: z.array(EngineFileCheck).max(8).default([]),
  })
  export type Expectation = z.infer<typeof Expectation>

  export const Live = z.strictObject({
    providers: z.array(Provider).min(1),
    runs: z.number().int().min(1).max(50).default(5),
    preCommitRuns: z.number().int().min(1).max(10).default(3),
    minPassRate: z.number().min(0).max(1),
    maxTokens: z.number().int().min(16).max(4096).default(256),
    cells: z.record(z.string().min(1), Expectation).refine((cells) => Object.keys(cells).length > 0, {
      message: "a live block needs at least one cell expectation",
    }),
  })
  export type Live = z.infer<typeof Live>

  const Shape = z.strictObject({
    id: z.string().regex(/^[a-z][a-z0-9-]*(\.[a-z0-9-]+)+$/),
    title: z.string().min(1),
    control: z.string().min(1),
    proves: z.array(Control.Id).min(1),
    enforcedBy: z.enum(["gateway", "console", "engine", "bot"]),
    knownGap: z.string().min(1).optional(),
    knownGapPlatforms: z.array(Platform).min(1).max(3).optional(),
    needs: z.array(Need).max(2).default([]),
    surfaces: z.array(Surface).min(1).default(["integration"]),
    covers: z.array(z.string().min(1)).min(1),
    gatewayEnv: z.record(z.string().regex(/^GATEWAY_[A-Z0-9_]+$/), z.string()).default({}),
    setup: z.array(SetupStep).default([]),
    teardown: z.array(SetupStep).default([]),
    script: z.array(ScriptedReply).default([]),
    principals: z.record(Identifier, Principal).default({}),
    steps: z.array(Step).default([]),
    engineProfile: EngineProfile.optional(),
    mcp: FakeScript.Mcp.optional(),
    web: FakeScript.Web.optional(),
    idp: FakeIdpScript.Script.optional(),
    bot: BotBlock.optional(),
    request: ChatRequest.optional(),
    cells: z.record(z.string().min(1), Expectation).refine((cells) => Object.keys(cells).length > 0, {
      message: "a case needs at least one cell expectation",
    }),
    live: Live.optional(),
  })

  export const FIELDS: readonly string[] = Object.keys(Shape.shape)

  type ShapeValue = z.infer<typeof Shape>
  type Issue = { readonly path: (string | number)[]; readonly message: string }

  const RESERVED_PRINCIPALS: readonly string[] = [OWNER, ANONYMOUS]

  function engineIssues(spec: ShapeValue): Issue[] {
    if (!spec.surfaces.includes("engine") || spec.request === undefined) return []
    const messages = spec.request.messages.some((message) => message.role !== "user")
      ? [
          {
            path: ["request", "messages"],
            message: "the engine surface sends one user prompt, so an engine case may only hold user messages",
          },
        ]
      : []
    const tools =
      spec.request.tools.length > 0
        ? [
            {
              path: ["request", "tools"],
              message: "the engine surface uses the engine's own tools, so an engine case may not declare tools",
            },
          ]
        : []
    return [...messages, ...tools]
  }

  function agentIssues(spec: ShapeValue): Issue[] {
    if (spec.request?.agent === undefined) return []
    if (spec.surfaces.every((surface) => surface === "engine")) return []
    return [
      {
        path: ["request", "agent"],
        message: "only the engine surface runs a named agent, so a case that names one may run only on the engine",
      },
    ]
  }

  function engineTurnIssues(spec: ShapeValue): Issue[] {
    if (spec.request?.engineTurn === undefined) return []
    if (spec.surfaces.every((surface) => surface === "engine")) return []
    return [
      {
        path: ["request", "engineTurn"],
        message:
          "only the engine surface takes engine turn options, so a case that sets them may run only on the engine",
      },
    ]
  }

  function webuiTurnIssues(spec: ShapeValue): Issue[] {
    if (spec.request?.webuiTurn === undefined) return []
    if (spec.surfaces.every((surface) => surface === "webui")) return []
    return [
      {
        path: ["request", "webuiTurn"],
        message:
          "only the WebUI surface answers gateway tool approvals, so a case that sets them may run only on the WebUI",
      },
    ]
  }

  function declaredClientIssues(spec: ShapeValue): Issue[] {
    if ((spec.request?.declaredClient ?? "webui") === "webui") return []
    if (spec.surfaces.every((surface) => surface === "webui")) return []
    return [
      {
        path: ["request", "declaredClient"],
        message:
          "only the WebUI surface sends a declared client header, so a case that declares another client may run only on the WebUI",
      },
    ]
  }

  function turnSelectionIssues(spec: ShapeValue): Issue[] {
    const request = spec.request
    if (request === undefined) return []
    const selects =
      request.personaName !== undefined || request.skillNames.length > 0 || request.declarativePluginNames.length > 0
    if (!selects || spec.surfaces.every((surface) => surface === "webui")) return []
    return [
      {
        path: ["request"],
        message:
          "only the WebUI turn names a persona, skills or declarative plugins, so a case that sets them may run only on the WebUI",
      },
    ]
  }

  function omitMaxTokensIssues(spec: ShapeValue): Issue[] {
    if (!requestShapes(spec).some(({ body }) => body.omitMaxTokens)) return []
    if (spec.surfaces.every((surface) => surface === "integration")) return []
    return [
      {
        path: ["request", "omitMaxTokens"],
        message:
          "only the integration surface sends a max tokens field, so a case that omits it may run only on the integration surface",
      },
    ]
  }

  function toolPreferenceIssues(spec: ShapeValue): Issue[] {
    if (Object.keys(spec.request?.toolPreferences ?? {}).length === 0) return []
    if (spec.surfaces.every((surface) => surface === "webui")) return []
    return [
      {
        path: ["request", "toolPreferences"],
        message: "only the WebUI turn sends tool preferences, so a case that sets them may run only on the WebUI",
      },
    ]
  }

  function onlySurface(spec: ShapeValue, surface: Surface): boolean {
    return spec.surfaces.length === 1 && spec.surfaces[0] === surface
  }

  function gatewayStepIssues(spec: ShapeValue): Issue[] {
    const steps = spec.steps.filter(isGatewayStep)
    const keyed = steps.filter((step) => step.key !== undefined)
    const signedIn = steps.filter((step) => step.key === undefined)
    return [
      ...(keyed.length > 0 && !onlySurface(spec, "integration")
        ? [
            {
              path: ["surfaces"],
              message: "gateway steps with an integration key call as that key and need the integration surface alone",
            },
          ]
        : []),
      ...(keyed.some((step) => step.as !== OWNER)
        ? [{ path: ["steps"], message: "a gateway step with an integration key acts as that key, not as a caller" }]
        : []),
      ...(signedIn.length > 0 && !onlySurface(spec, "webui") && !onlySurface(spec, "engine")
        ? [
            {
              path: ["surfaces"],
              message: "gateway steps act as a signed-in WebUI caller and need the webui surface alone",
            },
          ]
        : []),
      ...(onlySurface(spec, "engine") && signedIn.some((step) => step.as !== OWNER)
        ? [
            {
              path: ["steps"],
              message:
                "a gateway step in an engine case acts as the owner, whose WebUI sign-in shares the owner's gateway sessions with the owner's engine",
            },
          ]
        : []),
      ...(signedIn.some((step) => !step.path.startsWith("/api/v1/"))
        ? [{ path: ["steps"], message: "a WebUI gateway step calls only /api/v1/ routes" }]
        : []),
    ]
  }

  function botIssues(spec: ShapeValue): Issue[] {
    const botSteps = spec.steps.filter(isBotStep)
    const onBot = spec.surfaces.includes("bot")
    const alone = spec.surfaces.length === 1 && onBot
    const stray =
      (botSteps.length > 0 || spec.bot !== undefined) && !alone
        ? [{ path: ["surfaces"], message: "bot steps and a bot block need the bot surface alone" }]
        : []
    if (!onBot) return stray
    const needs = [
      ...(spec.bot === undefined
        ? [{ path: ["bot"], message: "a case on the bot surface needs a bot block naming its bot host" }]
        : []),
      ...(botSteps.length === 0
        ? [{ path: ["steps"], message: "a case on the bot surface needs at least one bot step" }]
        : []),
      ...(spec.request === undefined
        ? []
        : [{ path: ["request"], message: "the bot surface sends its turns as bot steps, not a chat request" }]),
      ...(spec.live === undefined
        ? []
        : [{ path: ["live"], message: "the bot surface sends no model request, so a bot case has no live block" }]),
      ...(spec.steps.some(isClockStep)
        ? [
            {
              path: ["steps"],
              message:
                "the bot lane gives the bot host the stack clock when it starts and has no clock driver, so a bot case may not move the clock",
            },
          ]
        : []),
    ]
    return [...stray, ...needs]
  }

  function signInIssues(spec: ShapeValue): Issue[] {
    if (spec.request?.signIn !== "before-steps" || spec.request.as !== OWNER) return []
    return [
      {
        path: ["request", "signIn"],
        message: "the owner is signed in once per run, so only a principal's request can sign in before the steps",
      },
    ]
  }

  function shapeIssues(spec: ShapeValue): Issue[] {
    const chat = spec.surfaces.some(isChatSurface)
    const missingRequest =
      chat && spec.request === undefined && spec.steps.length === 0
        ? [{ path: ["request"], message: "a case on a chat surface needs a request or steps" }]
        : []
    const engineOnly =
      (spec.engineProfile !== undefined ||
        spec.steps.some((step) => isEngineStep(step) || isEngineFileStep(step) || isConsoleDeviceRoutesStep(step))) &&
      (spec.surfaces.length !== 1 || spec.surfaces[0] !== "engine")
        ? [{ path: ["surfaces"], message: "engine steps and an engine profile need the engine surface alone" }]
        : []
    const missingSteps =
      spec.surfaces.includes("console-api") && !spec.steps.some((step) => isConsoleStep(step) || isFormStep(step))
        ? [{ path: ["steps"], message: "a console-api case needs at least one console call in steps" }]
        : []
    const strayRequest =
      !chat && spec.request !== undefined
        ? [{ path: ["request"], message: "a console-api only case sends no chat request" }]
        : []
    return [...missingRequest, ...missingSteps, ...strayRequest, ...engineOnly]
  }

  function callersOf(spec: ShapeValue): string[] {
    const consoleCallers = [
      ...spec.setup.filter(isConsoleStep),
      ...spec.teardown.filter(isConsoleStep),
      ...spec.steps.filter(isConsoleStep),
    ].flatMap((step) => [
      step.as,
      ...step.expectAudit.flatMap((check) => (check.actor === undefined ? [] : [check.actor])),
    ])
    const formCallers = spec.steps
      .filter(isFormStep)
      .flatMap((step) => [
        step.as,
        ...step.expectAudit.flatMap((check) => (check.actor === undefined ? [] : [check.actor])),
      ])
    const gatewayCallers = spec.steps
      .filter(isGatewayStep)
      .filter((step) => step.key === undefined)
      .map((step) => step.as)
    const botActors = spec.steps
      .filter(isBotStep)
      .flatMap((step) => step.expectAudit.flatMap((check) => (check.actor === undefined ? [] : [check.actor])))
    return [
      ...consoleCallers,
      ...formCallers,
      ...gatewayCallers,
      ...botActors,
      ...(spec.request === undefined ? [] : [spec.request.as]),
    ]
  }

  function licenceFormIssues(spec: ShapeValue): Issue[] {
    return spec.steps
      .filter((step) => isLicenceFormStep(step) && step.as === OWNER)
      .map(() => ({
        path: ["steps"],
        message: "a licence form action acts as a principal; the owner changes the licence with a licence step",
      }))
  }

  function principalIssues(spec: ShapeValue): Issue[] {
    const declared = Object.keys(spec.principals)
    const reserved = declared
      .filter((name) => RESERVED_PRINCIPALS.includes(name))
      .map((name) => ({ path: ["principals", name], message: `${name} is reserved for the harness` }))
    const unknown = [...new Set(callersOf(spec))]
      .filter((name) => !RESERVED_PRINCIPALS.includes(name) && !declared.includes(name))
      .map((name) => ({ path: ["principals"], message: `the case acts as ${name}, which it does not declare` }))
    const lowered = declared.map((name) => name.toLowerCase())
    const clashing = declared
      .filter((name, index) => lowered.indexOf(name.toLowerCase()) !== index)
      .map((name) => ({ path: ["principals", name], message: `${name} differs from another principal only by case` }))
    const long = declared
      .filter((name) => name.length > 32)
      .map((name) => ({
        path: ["principals", name],
        message: `the principal name ${name} is longer than 32 characters`,
      }))
    return [...reserved, ...unknown, ...clashing, ...long, ...idpPrincipalIssues(spec)]
  }

  function sessionCallers(spec: ShapeValue): string[] {
    const consoleSteps = [
      ...spec.setup.filter(isConsoleStep),
      ...spec.teardown.filter(isConsoleStep),
      ...spec.steps.filter(isConsoleStep),
    ]
    return [
      ...consoleSteps.filter((step) => step.auth !== "bearer").map((step) => step.as),
      ...spec.steps.filter(isFormStep).map((step) => step.as),
    ]
  }

  function idpPrincipalIssues(spec: ShapeValue): Issue[] {
    const scripted = Object.keys(spec.idp?.users ?? {})
    const idpPrincipals = Object.entries(spec.principals).flatMap(([name, principal]) =>
      isIdpPrincipal(principal) ? [{ name, user: principal.idp.user }] : [],
    )
    const unscripted = idpPrincipals
      .filter((principal) => !scripted.includes(principal.user))
      .map((principal) => ({
        path: ["principals", principal.name],
        message: `the principal ${principal.name} signs in through the fake identity provider as ${principal.user}, which the idp block does not script`,
      }))
    const names = idpPrincipals.map((principal) => principal.name)
    const sessions = [...new Set(sessionCallers(spec))]
      .filter((name) => names.includes(name))
      .map((name) => ({
        path: ["principals", name],
        message: `the principal ${name} signs in through the fake identity provider, so it has no console session; use auth bearer`,
      }))
    return [...unscripted, ...sessions]
  }

  function mcpIssues(spec: ShapeValue): Issue[] {
    const servers = Object.keys(spec.mcp?.servers ?? {})
    return (spec.request?.mcpServers ?? [])
      .filter((name) => !servers.includes(name))
      .map((name) => ({
        path: ["request", "mcpServers"],
        message: `the request names the fake MCP server ${name}, which the mcp block does not script`,
      }))
  }

  function requestShapes(spec: ShapeValue): { readonly path: (string | number)[]; readonly body: RequestBody }[] {
    if (spec.request === undefined) return []
    return [
      { path: ["request"], body: spec.request },
      ...spec.request.before.map((body, index) => ({ path: ["request", "before", index], body })),
    ]
  }

  function bodyIssues(body: RequestBody): string[] {
    if (body.kind === "embeddings") {
      return [
        ...(body.input.length === 0 ? ["an embeddings request needs input"] : []),
        ...(body.messages.length + body.tools.length + body.mcpServers.length > 0
          ? ["an embeddings request sends only input, never messages, tools or MCP servers"]
          : []),
        ...(body.stream ? ["an embeddings request does not stream"] : []),
        ...(body.systemOverride === undefined
          ? []
          : ["an embeddings request sends only input, never a system override"]),
      ]
    }
    return [
      ...(body.messages.length === 0 ? [`a ${body.kind} request needs messages`] : []),
      ...(body.input.length > 0 ? ["only an embeddings request takes input"] : []),
      ...(body.messages.some((message) => message.role !== "user" && message.attachments.length > 0)
        ? ["only user messages carry attachments"]
        : []),
    ]
  }

  const INTEGRATION_ONLY: readonly Surface[] = ["webui", "engine"]

  const SYSTEM_OVERRIDE_REFUSED =
    "the engine surface sends one user prompt and the Chat Completions wire has no system override field, so only a WebUI turn or a Responses request carries one"

  function systemOverrideRefused(body: RequestBody, surfaces: readonly Surface[]): boolean {
    if (body.systemOverride === undefined || body.kind === "embeddings") return false
    return surfaces.includes("engine") || (body.kind === "chat" && surfaces.includes("integration"))
  }

  function requestIssues(spec: ShapeValue): Issue[] {
    return requestShapes(spec).flatMap(({ path, body }) => {
      const attachments = body.messages.flatMap((message) => message.attachments)
      const surfaceBound = [
        ...(body.kind !== "chat" && spec.surfaces.some((surface) => INTEGRATION_ONLY.includes(surface))
          ? ["embeddings and responses requests run only on the integration surface"]
          : []),
        ...(attachments.length > 0 && spec.surfaces.includes("engine")
          ? ["the engine surface sends one text prompt, so an engine case may not attach files"]
          : []),
        ...(attachments.some(isRemoteImage) && spec.surfaces.includes("webui")
          ? ["the WebUI turn carries only inline attachments, so a remote image URL needs the integration surface"]
          : []),
        ...(systemOverrideRefused(body, spec.surfaces) ? [SYSTEM_OVERRIDE_REFUSED] : []),
      ]
      return [...bodyIssues(body), ...surfaceBound].map((message) => ({ path, message }))
    })
  }

  function appliesToEngine(key: string, cells: Readonly<Record<string, Expectation>>): boolean {
    if (key.endsWith("@engine")) return true
    return !key.includes("@") && cells[`${key}@engine`] === undefined
  }

  function expectationBlocks(spec: ShapeValue): [string, Readonly<Record<string, Expectation>>][] {
    return [
      ["cells", spec.cells],
      ...(spec.live === undefined
        ? []
        : [["live", spec.live.cells] as [string, Readonly<Record<string, Expectation>>]]),
    ]
  }

  function platformIssues(spec: ShapeValue): Issue[] {
    const gap =
      spec.knownGapPlatforms !== undefined && spec.knownGap === undefined
        ? [
            {
              path: ["knownGapPlatforms"],
              message: "knownGapPlatforms names where a knownGap holds, so it needs knownGap",
            },
          ]
        : []
    const engineOnly = spec.surfaces.length === 1 && spec.surfaces[0] === "engine"
    const needs =
      spec.needs.length > 0 && !engineOnly
        ? [
            {
              path: ["needs"],
              message: "the sandbox needs are the engine's, so a case with needs runs on the engine alone",
            },
          ]
        : []
    const files = engineOnly
      ? []
      : expectationBlocks(spec).flatMap(([block, cells]) =>
          Object.entries(cells)
            .filter(([, expectation]) => expectation.engineFiles.length > 0)
            .map(([key]) => ({
              path: [block, key, "engineFiles"],
              message: "engineFiles reads the engine profile, so a case that checks them runs on the engine alone",
            })),
        )
    return [...gap, ...needs, ...files]
  }

  export function knownGapOn(
    spec: Pick<Case, "knownGap" | "knownGapPlatforms">,
    platform: NodeJS.Platform = process.platform,
  ): string | undefined {
    if (spec.knownGap === undefined) return undefined
    if (spec.knownGapPlatforms === undefined) return spec.knownGap
    return spec.knownGapPlatforms.some((listed) => listed === platform) ? spec.knownGap : undefined
  }

  function headerIssues(spec: ShapeValue): Issue[] {
    if (!spec.surfaces.includes("engine")) return []
    const blocks: [string, Readonly<Record<string, Expectation>>][] = [
      ["cells", spec.cells],
      ...(spec.live === undefined
        ? []
        : [["live", spec.live.cells] as [string, Readonly<Record<string, Expectation>>]]),
    ]
    return blocks.flatMap(([block, cells]) =>
      Object.entries(cells)
        .filter(([key, expectation]) => appliesToEngine(key, cells) && expectation.expectHeaders.length > 0)
        .map(([key]) => ({
          path: [block, key, "expectHeaders"],
          message: `the engine surface has no gateway response headers, so ${key} may not check headers on it`,
        })),
    )
  }

  export const Schema = Shape.superRefine((spec, context) => {
    for (const issue of [
      ...engineIssues(spec),
      ...agentIssues(spec),
      ...engineTurnIssues(spec),
      ...webuiTurnIssues(spec),
      ...declaredClientIssues(spec),
      ...toolPreferenceIssues(spec),
      ...omitMaxTokensIssues(spec),
      ...turnSelectionIssues(spec),
      ...gatewayStepIssues(spec),
      ...botIssues(spec),
      ...signInIssues(spec),
      ...shapeIssues(spec),
      ...principalIssues(spec),
      ...licenceFormIssues(spec),
      ...mcpIssues(spec),
      ...requestIssues(spec),
      ...headerIssues(spec),
      ...platformIssues(spec),
    ])
      context.addIssue({ code: "custom", path: issue.path, message: issue.message })
  })

  export type Case = z.infer<typeof Schema>

  export const WILDCARD_CELL = "*"

  function pickCell(cells: Readonly<Record<string, Expectation>>, cell: string, surface: Surface): Expectation | null {
    return (
      cells[`${cell}@${surface}`] ?? cells[cell] ?? cells[`${WILDCARD_CELL}@${surface}`] ?? cells[WILDCARD_CELL] ?? null
    )
  }

  export function expectationFor(
    spec: Case,
    lane: Lane,
    cell: string,
    surface: Surface = "integration",
  ): Expectation | null {
    if (!spec.surfaces.includes(surface)) return null
    if (lane === "deterministic") return pickCell(spec.cells, cell, surface)
    return spec.live === undefined ? null : pickCell(spec.live.cells, cell, surface)
  }
}
