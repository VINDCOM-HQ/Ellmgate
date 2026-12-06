import { HttpTool, TransformTool, isTransformTool, type HttpRequest } from "./schema"
import { renderString } from "./template"
import { validateArgs } from "./input-schema"
import { buildRequest, makeContext, type RenderedRequest } from "./request"
import { mapResponse, type UpstreamResponse } from "./response"
import { checkHost } from "./host-guard"
import { retryWaitMs, withIdempotencyKey, type RetryOutcome } from "./retry"

export type HttpExecutor = (request: RenderedRequest, options: { timeoutMs: number }) => Promise<UpstreamResponse>

export interface ExecuteOptions {
  secrets?: Record<string, string>
  config?: Record<string, unknown>
  allowedHosts: string[]
  executor: HttpExecutor
  defaultTimeoutMs?: number
  maxResponseBytes?: number
  wait?: (ms: number) => Promise<void>
}

export interface ExecuteResult {
  ok: boolean
  output: string
}

const DEFAULT_TIMEOUT_MS = 30_000
const HARD_TIMEOUT_MS = 120_000

export async function executeTool(
  tool: HttpTool | TransformTool,
  args: Record<string, unknown>,
  options: ExecuteOptions,
): Promise<ExecuteResult> {
  const validated = validateArgs(tool.input, args)
  if (!validated.ok) {
    return { ok: false, output: `Invalid arguments: ${validated.errors.join("; ")}` }
  }

  const context = makeContext({
    input: validated.values,
    config: options.config,
    secrets: options.secrets,
  })

  if (isTransformTool(tool)) {
    return { ok: true, output: renderString(tool.transform.output, context, "text") }
  }

  const steps = tool.steps ?? [{ id: "__single__", request: tool.request! }]
  const stepResults: Record<string, unknown> = {}

  for (const step of steps) {
    context.steps = stepResults
    const guard = checkHost(renderPreviewUrl(step.request, context), options.allowedHosts)
    if (!guard.allowed) {
      return { ok: false, output: `Request blocked: ${guard.reason}` }
    }
    let response: UpstreamResponse
    try {
      response = await runWithRetry(step.request, context, tool.auth, options)
    } catch (error) {
      return { ok: false, output: `Request failed: ${error instanceof Error ? error.message : String(error)}` }
    }
    stepResults[step.id] = { status: response.status, headers: response.headers, body: response.body }
    context.steps = stepResults
    if (response.status < 200 || response.status >= 300) {
      return { ok: false, output: mapResponse(tool.response, response, context) }
    }
    if (step === steps[steps.length - 1]) {
      return { ok: true, output: mapResponse(tool.response, response, context) }
    }
  }
  return { ok: true, output: "" }
}

function renderPreviewUrl(request: HttpRequest, context: ReturnType<typeof makeContext>): string {
  return renderString(request.url, context, "url")
}

async function runWithRetry(
  request: HttpRequest,
  context: ReturnType<typeof makeContext>,
  pluginAuth: HttpTool["auth"],
  options: ExecuteOptions,
): Promise<UpstreamResponse> {
  const built = buildRequest(request, context, pluginAuth)
  const rendered = { ...built, headers: withIdempotencyKey(built.headers, request, () => crypto.randomUUID()) }
  const timeoutMs = clampTimeout(request.timeoutMs ?? options.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS)

  for (let attempt = 1; ; attempt++) {
    const outcome = await attemptOnce(rendered, timeoutMs, options)
    const wait = retryWaitMs(request, attempt, outcome.retry, Date.now())
    if (wait === null) {
      if (outcome.response) return outcome.response
      throw outcome.error
    }
    await (options.wait ?? sleep)(wait)
  }
}

type Attempt =
  | { response: UpstreamResponse; retry: RetryOutcome }
  | { response: null; error: unknown; retry: RetryOutcome }

async function attemptOnce(rendered: RenderedRequest, timeoutMs: number, options: ExecuteOptions): Promise<Attempt> {
  try {
    const response = await options.executor(rendered, { timeoutMs })
    return { response, retry: { kind: "response", status: response.status, headers: response.headers } }
  } catch (error) {
    return { response: null, error, retry: { kind: "error" } }
  }
}

function clampTimeout(value: number): number {
  return Math.min(Math.max(1, value), HARD_TIMEOUT_MS)
}

function sleep(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve()
  return new Promise((resolve) => setTimeout(resolve, ms))
}
