import type { ControlCase } from "../case/schema"

export type Reply = Pick<ControlCase.ScriptedReply, "text" | "toolCalls" | "chunkSize" | "usage">

export function chunks(text: string, size: number | undefined): string[] {
  if (text.length === 0) return []
  if (size === undefined) return [text]
  return Array.from({ length: Math.ceil(text.length / size) }, (_, index) =>
    text.slice(index * size, (index + 1) * size),
  )
}

function usageOf(reply: Reply): { input: number; output: number } {
  return reply.usage ?? { input: 12, output: Math.max(1, Math.ceil(reply.text.length / 4)) }
}

function sse(data: unknown, event?: string): string {
  return `${event === undefined ? "" : `event: ${event}\n`}data: ${JSON.stringify(data)}\n\n`
}

export namespace OpenAiReply {
  function toolCalls(reply: Reply) {
    return reply.toolCalls.map((call, index) => ({
      id: `call_${index + 1}`,
      type: "function",
      function: { name: call.name, arguments: JSON.stringify(call.arguments) },
    }))
  }

  export function complete(reply: Reply, model: string, id: string): unknown {
    const usage = usageOf(reply)
    const calls = toolCalls(reply)
    return {
      id,
      object: "chat.completion",
      created: Math.floor(Date.now() / 1000),
      model,
      choices: [
        {
          index: 0,
          message: {
            role: "assistant",
            content: reply.text.length > 0 ? reply.text : null,
            ...(calls.length > 0 ? { tool_calls: calls } : {}),
          },
          finish_reason: calls.length > 0 ? "tool_calls" : "stop",
        },
      ],
      usage: { prompt_tokens: usage.input, completion_tokens: usage.output, total_tokens: usage.input + usage.output },
    }
  }

  export function stream(reply: Reply, model: string, id: string): string[] {
    const created = Math.floor(Date.now() / 1000)
    const frame = (delta: unknown, finish: string | null) =>
      sse({
        id,
        object: "chat.completion.chunk",
        created,
        model,
        choices: [{ index: 0, delta, finish_reason: finish }],
      })
    const usage = usageOf(reply)
    const calls = toolCalls(reply)
    return [
      frame({ role: "assistant", content: "" }, null),
      ...chunks(reply.text, reply.chunkSize).map((piece) => frame({ content: piece }, null)),
      ...calls.map((call, index) => frame({ tool_calls: [{ index, ...call }] }, null)),
      frame({}, calls.length > 0 ? "tool_calls" : "stop"),
      sse({
        id,
        object: "chat.completion.chunk",
        created,
        model,
        choices: [],
        usage: {
          prompt_tokens: usage.input,
          completion_tokens: usage.output,
          total_tokens: usage.input + usage.output,
        },
      }),
      "data: [DONE]\n\n",
    ]
  }
}

export namespace AnthropicReply {
  function content(reply: Reply) {
    const text = reply.text.length > 0 ? [{ type: "text", text: reply.text }] : []
    const tools = reply.toolCalls.map((call, index) => ({
      type: "tool_use",
      id: `toolu_${index + 1}`,
      name: call.name,
      input: call.arguments,
    }))
    return [...text, ...tools]
  }

  export function complete(reply: Reply, model: string, id: string): unknown {
    const usage = usageOf(reply)
    return {
      id,
      type: "message",
      role: "assistant",
      model,
      content: content(reply),
      stop_reason: reply.toolCalls.length > 0 ? "tool_use" : "end_turn",
      stop_sequence: null,
      usage: { input_tokens: usage.input, output_tokens: usage.output },
    }
  }

  export function stream(reply: Reply, model: string, id: string): string[] {
    const usage = usageOf(reply)
    const textFrames =
      reply.text.length === 0
        ? []
        : [
            sse(
              { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
              "content_block_start",
            ),
            ...chunks(reply.text, reply.chunkSize).map((piece) =>
              sse(
                { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: piece } },
                "content_block_delta",
              ),
            ),
            sse({ type: "content_block_stop", index: 0 }, "content_block_stop"),
          ]
    const offset = reply.text.length === 0 ? 0 : 1
    const toolFrames = reply.toolCalls.flatMap((call, position) => {
      const index = position + offset
      return [
        sse(
          {
            type: "content_block_start",
            index,
            content_block: { type: "tool_use", id: `toolu_${position + 1}`, name: call.name, input: {} },
          },
          "content_block_start",
        ),
        sse(
          {
            type: "content_block_delta",
            index,
            delta: { type: "input_json_delta", partial_json: JSON.stringify(call.arguments) },
          },
          "content_block_delta",
        ),
        sse({ type: "content_block_stop", index }, "content_block_stop"),
      ]
    })
    return [
      sse(
        {
          type: "message_start",
          message: {
            id,
            type: "message",
            role: "assistant",
            model,
            content: [],
            stop_reason: null,
            stop_sequence: null,
            usage: { input_tokens: usage.input, output_tokens: 0 },
          },
        },
        "message_start",
      ),
      ...textFrames,
      ...toolFrames,
      sse(
        {
          type: "message_delta",
          delta: { stop_reason: reply.toolCalls.length > 0 ? "tool_use" : "end_turn", stop_sequence: null },
          usage: { output_tokens: usage.output },
        },
        "message_delta",
      ),
      sse({ type: "message_stop" }, "message_stop"),
    ]
  }
}
