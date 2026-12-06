import { AssistantApi } from "@vindcom/platform-core/assistant/assistant-api"
import { getCommandClient } from "#lib/server/redis.ts"
import { subscribeChannel } from "#lib/server/redis-channel-hub.ts"
import { logger } from "#lib/server/server-logger.ts"

export type AssistantEvent = AssistantApi.Event

export type AssistantAudience = { readonly tenantId: string; readonly userId: string }

let deliveries: Promise<void> = Promise.resolve()

function eventsChannel(audience: AssistantAudience): string {
  return `assistant:events:${audience.tenantId}:${audience.userId}`
}

async function publish(channel: string, message: string): Promise<void> {
  try {
    const client = await getCommandClient()
    if (!client) throw new Error("Redis is not available")
    await client.publish(channel, message)
  } catch (error) {
    logger.warn("assistant event not delivered", { error })
  }
}

function parseEvent(message: string): AssistantEvent | null {
  try {
    const parsed = AssistantApi.Event.safeParse(JSON.parse(message))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

export function emitAssistantEvent(audience: AssistantAudience, event: AssistantEvent): void {
  const checked = AssistantApi.Event.safeParse(event)
  if (!checked.success) {
    logger.warn("assistant event refused by its schema", { type: event.type })
    return
  }
  const channel = eventsChannel(audience)
  const message = JSON.stringify(checked.data)
  deliveries = deliveries.then(() => publish(channel, message))
}

export function assistantEventsDelivered(): Promise<void> {
  return deliveries
}

export async function subscribeAssistantEvents(
  audience: AssistantAudience,
  listener: (event: AssistantEvent) => void,
): Promise<(() => void) | null> {
  return subscribeChannel(eventsChannel(audience), (message) => {
    const event = parseEvent(message)
    if (event) listener(event)
  })
}
