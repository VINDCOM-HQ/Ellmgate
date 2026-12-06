import { z } from "zod"

export const MANIFEST_API_VERSION = "ellmgate.plugin/v1"

const identifier = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9][a-z0-9-]*$/, "must be lowercase letters, digits, and hyphens")

const toolIdentifier = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9][a-z0-9_]*$/, "must be lowercase letters, digits, and underscores")

export const ScalarValue = z.union([z.string(), z.number(), z.boolean()])
export type ScalarValue = z.infer<typeof ScalarValue>

export const InputParam = z.strictObject({
  type: z.enum(["string", "number", "integer", "boolean"]),
  description: z.string().max(1024).optional(),
  required: z.boolean().optional(),
  enum: z.array(z.string()).min(1).optional(),
  default: ScalarValue.optional(),
})
export type InputParam = z.infer<typeof InputParam>

export const AuthBlock = z.discriminatedUnion("scheme", [
  z.strictObject({ scheme: z.literal("bearer"), token: z.string().min(1) }),
  z.strictObject({ scheme: z.literal("basic"), username: z.string().min(1), password: z.string().min(1) }),
  z.strictObject({
    scheme: z.literal("api_key"),
    name: z.string().min(1),
    value: z.string().min(1),
    in: z.enum(["header", "query"]),
  }),
])
export type AuthBlock = z.infer<typeof AuthBlock>

const HTTP_TOKEN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,64}$/
const RESERVED_HEADERS: ReadonlySet<string> = new Set([
  "authorization",
  "host",
  "content-length",
  "content-type",
  "cookie",
])

const idempotencyHeader = z
  .string()
  .regex(HTTP_TOKEN, "must be an HTTP header name")
  .refine((name) => !RESERVED_HEADERS.has(name.toLowerCase()), "must not be a credential or framing header")

export const RetryPolicy = z.strictObject({
  attempts: z.number().int().min(1).max(5),
  backoffMs: z.number().int().min(0).max(10_000).optional(),
  idempotencyHeader: idempotencyHeader.optional(),
})
export type RetryPolicy = z.infer<typeof RetryPolicy>

const templatedString = z.string().max(8192)
const templatedMap = z.record(z.string(), templatedString)

export const HttpRequest = z.strictObject({
  method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]),
  url: templatedString,
  headers: templatedMap.optional(),
  query: templatedMap.optional(),
  body: z.unknown().optional(),
  auth: AuthBlock.optional(),
  timeoutMs: z.number().int().min(1).max(120_000).optional(),
  retry: RetryPolicy.optional(),
})
export type HttpRequest = z.infer<typeof HttpRequest>

export const HttpStep = z.strictObject({
  id: toolIdentifier,
  request: HttpRequest,
})
export type HttpStep = z.infer<typeof HttpStep>

export const ResponseMapping = z.strictObject({
  whenOk: templatedString.optional(),
  whenError: templatedString.optional(),
})
export type ResponseMapping = z.infer<typeof ResponseMapping>

const ToolBase = z.strictObject({
  name: toolIdentifier,
  description: z.string().min(1).max(2048),
  input: z.record(z.string(), InputParam).optional(),
  auth: AuthBlock.optional(),
  response: ResponseMapping.optional(),
})

export const HttpTool = ToolBase.extend({
  request: HttpRequest.optional(),
  steps: z.array(HttpStep).min(1).max(8).optional(),
}).superRefine((tool, ctx) => {
  const hasRequest = tool.request !== undefined
  const hasSteps = tool.steps !== undefined
  if (hasRequest === hasSteps) {
    ctx.addIssue({
      code: "custom",
      message: "an http tool must declare exactly one of `request` or `steps`",
    })
  }
  if (hasSteps) {
    const ids = new Set<string>()
    for (const step of tool.steps ?? []) {
      if (ids.has(step.id)) {
        ctx.addIssue({ code: "custom", message: `duplicate step id "${step.id}"` })
      }
      ids.add(step.id)
    }
  }
})

export const TransformTool = ToolBase.extend({
  transform: z.strictObject({ output: templatedString }),
})

export type HttpTool = z.infer<typeof HttpTool>
export type TransformTool = z.infer<typeof TransformTool>

export const Tool = z.union([HttpTool, TransformTool])
export type Tool = z.infer<typeof Tool>

export const PluginManifest = z.strictObject({
  apiVersion: z.literal(MANIFEST_API_VERSION),
  name: identifier,
  description: z.string().min(1).max(2048),
  version: z.string().max(64).optional(),
  config: z.record(z.string(), ScalarValue).optional(),
  allowedHosts: z.array(z.string().min(1)).max(64).optional(),
  auth: AuthBlock.optional(),
  tools: z.array(Tool).min(1).max(64),
})
export type PluginManifest = z.infer<typeof PluginManifest>

export function isHttpTool(tool: Tool): tool is z.infer<typeof HttpTool> {
  return "request" in tool || "steps" in tool
}

export function isTransformTool(tool: Tool): tool is z.infer<typeof TransformTool> {
  return "transform" in tool
}

export interface ManifestParseResult {
  ok: boolean
  manifest?: PluginManifest
  errors: string[]
}

export function parseManifest(input: unknown): ManifestParseResult {
  const result = PluginManifest.safeParse(input)
  if (result.success) {
    const duplicateToolNames = findDuplicateToolNames(result.data.tools)
    if (duplicateToolNames.length > 0) {
      return { ok: false, errors: duplicateToolNames.map((name) => `duplicate tool name "${name}"`) }
    }
    return { ok: true, manifest: result.data, errors: [] }
  }
  return {
    ok: false,
    errors: result.error.issues.map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`),
  }
}

function findDuplicateToolNames(tools: Tool[]): string[] {
  const seen = new Set<string>()
  const duplicates = new Set<string>()
  for (const tool of tools) {
    if (seen.has(tool.name)) duplicates.add(tool.name)
    seen.add(tool.name)
  }
  return [...duplicates]
}
