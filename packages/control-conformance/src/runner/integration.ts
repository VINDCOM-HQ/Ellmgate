import { HeaderCheck } from "../case/header-check"
import { renderText, type RenderScope } from "../case/render"
import type { ControlCase } from "../case/schema"
import { chatContent, responsesContent } from "./attachments"
import {
  ERROR_CODE_HEADER,
  NO_ENGINE_FACTS,
  type Outcome,
  type Parsed,
  parseCompletion,
  parseEmbeddings,
  parseResponse,
  parseResponseStream,
  parseStream,
} from "./outcome"

export type IntegrationTarget = {
  readonly gatewayUrl: string
  readonly defaultKey: string
  readonly models: Readonly<Record<string, string>>
  readonly maxTokens: number
}

export type Sent = Omit<Outcome, "upstream" | "prior">

export const INTEGRATION_PATHS: Readonly<Record<ControlCase.RequestKind, string>> = {
  chat: "/v1/chat/completions",
  responses: "/v1/responses",
  embeddings: "/v1/embeddings",
}

export function modelName(target: Pick<IntegrationTarget, "models">, alias: ControlCase.ModelAlias): string {
  const ref = target.models[alias]
  if (ref === undefined) throw new Error(`no model is provisioned for alias ${alias}`)
  return ref.slice(ref.indexOf(":") + 1)
}

export const EMBEDDING_MODEL_KEY = "embedding"

function embeddingModelName(target: Pick<IntegrationTarget, "models">): string | null {
  const ref = target.models[EMBEDDING_MODEL_KEY]
  return ref === undefined ? null : ref.slice(ref.indexOf(":") + 1)
}

function chatTools(request: ControlCase.RequestBody): Record<string, unknown> {
  if (request.tools.length === 0) return {}
  return {
    tools: request.tools.map((tool) => ({
      type: "function",
      function: { name: tool.name, description: tool.description, parameters: tool.parameters },
    })),
  }
}

function responsesTools(request: ControlCase.RequestBody): Record<string, unknown> {
  if (request.tools.length === 0) return {}
  return {
    tools: request.tools.map((tool) => ({
      type: "function",
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
    })),
  }
}

export function requestPayload(
  request: ControlCase.RequestBody,
  target: Pick<IntegrationTarget, "models" | "maxTokens">,
  scope: RenderScope,
): unknown {
  const model = request.catalogueModel?.modelId ?? modelName(target, request.model)
  if (request.kind === "embeddings")
    return { model: embeddingModelName(target) ?? model, input: request.input.map((text) => renderText(text, scope)) }
  if (request.kind === "responses") {
    return {
      model,
      stream: request.stream,
      ...(request.omitMaxTokens ? {} : { max_output_tokens: target.maxTokens }),
      input: request.messages.map((message) => ({
        type: "message",
        role: message.role,
        content: responsesContent(message, scope),
      })),
      ...responsesTools(request),
      ...(request.systemOverride === undefined ? {} : { instructions: renderText(request.systemOverride, scope) }),
    }
  }
  return {
    model,
    stream: request.stream,
    ...(request.omitMaxTokens ? {} : { max_tokens: target.maxTokens }),
    messages: request.messages.map((message) => ({ role: message.role, content: chatContent(message, scope) })),
    ...chatTools(request),
  }
}

function parseFor(
  kind: ControlCase.RequestKind,
  streamed: boolean,
  text: string,
): Parsed & { embeddings: number | null } {
  if (kind === "embeddings") return parseEmbeddings(text)
  if (kind === "responses") return { ...(streamed ? parseResponseStream(text) : parseResponse(text)), embeddings: null }
  return { ...(streamed ? parseStream(text) : parseCompletion(text)), embeddings: null }
}

export async function sendIntegration(
  request: ControlCase.RequestBody,
  target: IntegrationTarget,
  scope: RenderScope,
): Promise<Sent> {
  const key = request.key === "default" ? target.defaultKey : renderText(`{{capture:${request.key}}}`, scope)
  const started = performance.now()
  const response = await fetch(`${target.gatewayUrl}${INTEGRATION_PATHS[request.kind]}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify(requestPayload(request, target, scope)),
    signal: AbortSignal.timeout(120_000),
  })
  const text = await response.text()
  const durationMs = performance.now() - started
  const streamed = (response.headers.get("content-type") ?? "").includes("text/event-stream")
  const parsed = parseFor(request.kind, streamed, text)
  return {
    status: response.status,
    errorCode: response.headers.get(ERROR_CODE_HEADER) ?? parsed.bodyCode,
    reply: parsed.reply,
    toolCalls: parsed.toolCalls,
    durationMs,
    engine: NO_ENGINE_FACTS,
    headers: HeaderCheck.collect(response.headers),
    embeddings: parsed.embeddings,
  }
}
