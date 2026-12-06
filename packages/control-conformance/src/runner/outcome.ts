import { z } from "zod"
import type { HeaderCheck } from "../case/header-check"
import type { JournalEntry } from "../upstream/server"

export const ERROR_CODE_HEADER = "x-ellmgate-error-code"

export type ToolCallSeen = { readonly name: string; readonly arguments: string }

export type ToolOutcome = { readonly name: string; readonly succeeded: boolean; readonly failure: string | null }

export type ApprovalOfferSeen = { readonly sessionApproval: boolean; readonly alwaysPatterns: readonly string[] }

export type EngineFacts = {
  readonly tools: readonly ToolOutcome[]
  readonly approvals: number
  readonly approvalOffers: readonly ApprovalOfferSeen[]
  readonly approvalRefusals: readonly string[]
  readonly secretFindings: readonly string[] | null
  readonly secretBlocked: boolean
  readonly turnError: string | null
  readonly problems: readonly string[]
}

export const NO_ENGINE_FACTS: EngineFacts = {
  tools: [],
  approvals: 0,
  approvalOffers: [],
  approvalRefusals: [],
  secretFindings: null,
  secretBlocked: false,
  turnError: null,
  problems: [],
}

export type Outcome = {
  readonly status: number
  readonly errorCode: string | null
  readonly reply: string
  readonly toolCalls: readonly ToolCallSeen[]
  readonly upstream: readonly JournalEntry[]
  readonly durationMs: number
  readonly engine: EngineFacts
  readonly headers: HeaderCheck.Seen
  readonly embeddings: number | null
  readonly prior: readonly PriorSend[]
}

export type PriorSend = {
  readonly status: number
  readonly errorCode: string | null
  readonly expected: readonly number[] | null
}

export type Parsed = Pick<Outcome, "reply" | "toolCalls"> & { readonly bodyCode: string | null }

const Completion = z.object({
  choices: z
    .array(
      z.object({
        message: z
          .object({
            content: z.string().nullable().optional(),
            tool_calls: z
              .array(z.object({ function: z.object({ name: z.string(), arguments: z.string() }) }))
              .optional(),
          })
          .optional(),
      }),
    )
    .default([]),
  error: z.object({ code: z.string().nullable().optional() }).optional(),
})

const Chunk = z.object({
  error: z.object({ code: z.string().nullable().optional() }).optional(),
  choices: z
    .array(
      z.object({
        delta: z
          .object({
            content: z.string().nullable().optional(),
            tool_calls: z
              .array(
                z.object({
                  index: z.number().int().default(0),
                  function: z.object({ name: z.string().optional(), arguments: z.string().optional() }).optional(),
                }),
              )
              .optional(),
          })
          .optional(),
      }),
    )
    .default([]),
})

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

export function parseCompletion(body: string): Parsed {
  const parsed = Completion.safeParse(parseJson(body))
  if (!parsed.success) return { reply: body, toolCalls: [], bodyCode: null }
  const message = parsed.data.choices[0]?.message
  return {
    reply: message?.content ?? "",
    toolCalls: (message?.tool_calls ?? []).map((call) => ({
      name: call.function.name,
      arguments: call.function.arguments,
    })),
    bodyCode: parsed.data.error?.code ?? null,
  }
}

export function parseStream(body: string): Parsed {
  const calls = new Map<number, { name: string; arguments: string }>()
  const pieces: string[] = []
  let bodyCode: string | null = null
  for (const line of body.split("\n")) {
    if (!line.startsWith("data:")) continue
    const data = line.slice(5).trim()
    if (data === "[DONE]") continue
    const chunk = Chunk.safeParse(parseJson(data))
    if (!chunk.success) continue
    bodyCode = chunk.data.error?.code ?? bodyCode
    const delta = chunk.data.choices[0]?.delta
    if (delta?.content) pieces.push(delta.content)
    for (const call of delta?.tool_calls ?? []) {
      const current = calls.get(call.index) ?? { name: "", arguments: "" }
      calls.set(call.index, {
        name: current.name + (call.function?.name ?? ""),
        arguments: current.arguments + (call.function?.arguments ?? ""),
      })
    }
  }
  return { reply: pieces.join(""), toolCalls: [...calls.values()], bodyCode }
}

const ResponseItem = z
  .object({
    type: z.string(),
    name: z.string().optional(),
    arguments: z.string().optional(),
    content: z.array(z.object({ type: z.string(), text: z.string().optional() }).passthrough()).optional(),
  })
  .passthrough()

const ResponseObject = z
  .object({
    output: z.array(ResponseItem).default([]),
    error: z.object({ code: z.string().nullable().optional() }).nullable().optional(),
  })
  .passthrough()

function responseText(items: readonly z.infer<typeof ResponseItem>[]): string {
  return items
    .filter((item) => item.type === "message")
    .flatMap((item) => item.content ?? [])
    .filter((part) => part.type === "output_text")
    .map((part) => part.text ?? "")
    .join("")
}

function responseCalls(items: readonly z.infer<typeof ResponseItem>[]): ToolCallSeen[] {
  return items
    .filter((item) => item.type === "function_call")
    .map((item) => ({ name: item.name ?? "", arguments: item.arguments ?? "" }))
}

export function parseResponse(body: string): Parsed {
  const parsed = ResponseObject.safeParse(parseJson(body))
  if (!parsed.success) return { reply: body, toolCalls: [], bodyCode: null }
  return {
    reply: responseText(parsed.data.output),
    toolCalls: responseCalls(parsed.data.output),
    bodyCode: parsed.data.error?.code ?? null,
  }
}

const ResponseEvent = z
  .object({
    type: z.string(),
    delta: z.string().optional(),
    item: ResponseItem.optional(),
    response: ResponseObject.optional(),
    error: z.object({ code: z.string().nullable().optional() }).passthrough().optional(),
  })
  .passthrough()

export function parseResponseStream(body: string): Parsed {
  const events = body
    .split("\n")
    .filter((line) => line.startsWith("data:"))
    .map((line) => ResponseEvent.safeParse(parseJson(line.slice(5).trim())))
    .flatMap((event) => (event.success ? [event.data] : []))
  const reply = events
    .filter((event) => event.type === "response.output_text.delta")
    .map((event) => event.delta ?? "")
    .join("")
  const items = events
    .filter((event) => event.type === "response.output_item.done" && event.item !== undefined)
    .flatMap((event) => (event.item === undefined ? [] : [event.item]))
  const codes = events.flatMap((event) => {
    const code = event.response?.error?.code ?? event.error?.code
    return typeof code === "string" ? [code] : []
  })
  return { reply, toolCalls: responseCalls(items), bodyCode: codes.at(-1) ?? null }
}

const Embeddings = z.object({ data: z.array(z.object({ embedding: z.array(z.number()) }).passthrough()) }).passthrough()

export function parseEmbeddings(body: string): Parsed & { readonly embeddings: number | null } {
  const parsed = Embeddings.safeParse(parseJson(body))
  const failure = Completion.safeParse(parseJson(body))
  return {
    reply: "",
    toolCalls: [],
    bodyCode: failure.success ? (failure.data.error?.code ?? null) : null,
    embeddings: parsed.success ? parsed.data.data.length : null,
  }
}
