import { getSubscriberClient } from "#lib/server/redis.ts"
import { logger } from "#lib/server/server-logger.ts"

export type ChannelListener = (message: string) => void

type SubscriberClient = NonNullable<Awaited<ReturnType<typeof getSubscriberClient>>>

type ChannelEntry = { readonly listeners: ReadonlySet<ChannelListener>; readonly ready: Promise<boolean> }

type Hub = { readonly client: SubscriberClient; readonly channels: ReadonlyMap<string, ChannelEntry> }

let hub: Hub | null = null

function dispatch(client: SubscriberClient, channel: string, message: string): void {
  if (hub?.client !== client) return
  hub.channels.get(channel)?.listeners.forEach((listener) => {
    try {
      listener(message)
    } catch (error) {
      logger.warn("redis channel listener failed", { channel, error })
    }
  })
}

async function currentClient(): Promise<SubscriberClient | null> {
  const client = await getSubscriberClient()
  if (!client) return null
  if (hub?.client === client) return client
  client.on("message", (channel: string, message: string) => dispatch(client, channel, message))
  hub = { client, channels: new Map() }
  return client
}

function withChannel(state: Hub, channel: string, entry: ChannelEntry | null): Hub {
  const others = [...state.channels].filter(([name]) => name !== channel)
  return { ...state, channels: new Map(entry ? [...others, [channel, entry]] : others) }
}

async function openChannel(client: SubscriberClient, channel: string): Promise<boolean> {
  try {
    await client.subscribe(channel)
    return true
  } catch (error) {
    logger.warn("redis channel subscribe failed", { channel, error })
    return false
  }
}

function removeListener(client: SubscriberClient, channel: string, listener: ChannelListener): void {
  if (hub?.client !== client) return
  const entry = hub.channels.get(channel)
  if (!entry) return
  const remaining = new Set([...entry.listeners].filter((existing) => existing !== listener))
  if (remaining.size > 0) {
    hub = withChannel(hub, channel, { ...entry, listeners: remaining })
    return
  }
  hub = withChannel(hub, channel, null)
  client.unsubscribe(channel).catch((error: unknown) => {
    logger.warn("redis channel unsubscribe failed", { channel, error })
  })
}

export async function subscribeChannel(channel: string, listener: ChannelListener): Promise<(() => void) | null> {
  const client = await currentClient()
  if (!client || hub?.client !== client) return null
  const existing = hub.channels.get(channel)
  const ready = existing?.ready ?? openChannel(client, channel)
  hub = withChannel(hub, channel, { listeners: new Set([...(existing?.listeners ?? []), listener]), ready })
  if (!(await ready)) {
    removeListener(client, channel, listener)
    return null
  }
  let subscribed = true
  return () => {
    if (!subscribed) return
    subscribed = false
    removeListener(client, channel, listener)
  }
}
