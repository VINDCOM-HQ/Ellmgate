import { type ReplyMessage, type SessionMessage, compareTimestamps } from "@ellmgate-ai/sdk"

type Provider = {
  id: string
  name?: string
  models: readonly Model[]
}

type Model = {
  id: string
  name?: string
  limits: {
    contextTokens: number
  }
}

type Context = {
  message: ReplyMessage
  provider?: Provider
  model?: Model
  providerLabel: string
  modelLabel: string
  limit: number | undefined
  input: number
  output: number
  reasoning: number
  cacheRead: number
  cacheWrite: number
  total: number
  usage: number | null
}

type Metrics = {
  totalCost: number
  context: Context | undefined
}

const cache = new WeakMap<SessionMessage[], WeakMap<Provider[], Metrics>>()

const tokenTotal = (msg: ReplyMessage) => {
  return msg.usage.inputTokens + msg.usage.cacheReadTokens + msg.usage.cacheWriteTokens
}

const lastAssistantWithTokens = (messages: SessionMessage[]) => {
  let latest: ReplyMessage | undefined
  for (const msg of messages) {
    if (msg.role !== "assistant") continue
    if (msg.isSummary) continue
    if (tokenTotal(msg) <= 0) continue
    if (!latest || compareTimestamps(msg.createdAt, latest.createdAt) > 0) {
      latest = msg
    }
  }
  return latest
}

const build = (messages: SessionMessage[], providers: Provider[]): Metrics => {
  const totalCost = messages.reduce((sum, msg) => sum + (msg.role === "assistant" ? msg.cost : 0), 0)
  const message = lastAssistantWithTokens(messages)
  if (!message) return { totalCost, context: undefined }

  const provider = providers.find((item) => item.id === message.providerId)
  const model = provider?.models.find((entry) => entry.id === message.modelId)
  const limit = model?.limits.contextTokens
  const total = tokenTotal(message)

  return {
    totalCost,
    context: {
      message,
      provider,
      model,
      providerLabel: provider?.name ?? message.providerId,
      modelLabel: model?.name ?? message.modelId,
      limit,
      input: message.usage.inputTokens,
      output: message.usage.outputTokens,
      reasoning: message.usage.reasoningTokens,
      cacheRead: message.usage.cacheReadTokens,
      cacheWrite: message.usage.cacheWriteTokens,
      total,
      usage: limit ? Math.round((total / limit) * 100) : null,
    },
  }
}

export function getSessionContextMetrics(messages: SessionMessage[], providers: Provider[]) {
  const byProvider = cache.get(messages)
  if (byProvider) {
    const hit = byProvider.get(providers)
    if (hit) return hit
  }

  const value = build(messages, providers)
  const next = byProvider ?? new WeakMap<Provider[], Metrics>()
  next.set(providers, value)
  if (!byProvider) cache.set(messages, next)
  return value
}
