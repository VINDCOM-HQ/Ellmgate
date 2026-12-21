import Redis from "ioredis"
import { env } from "#runtime-env"
import { redisTlsOptions } from "../../../scripts/redis-tls"
import { logger } from "./server-logger"

let commandClient: Redis | null = null
let subscriberClient: Redis | null = null
let initialized = false
let errorLogged = false

const CONNECT_TIMEOUT_MS = 5_000

function createClient(label: string): Redis {
  const config = env()
  const redisUrl = config.REDIS_URL

  const client = new Redis(redisUrl, {
    lazyConnect: true,
    connectTimeout: CONNECT_TIMEOUT_MS,
    maxRetriesPerRequest: 3,
    retryStrategy(times) {
      if (times > 10) return null
      return Math.min(times * 1000, 10_000)
    },
    enableOfflineQueue: false,
    ...redisTlsOptions(redisUrl, config.REDIS_TLS_CA_FILE),
  })

  client.on("error", (err) => {
    if (!errorLogged) {
      logger.error("redis connection error", { client: label, error: err })
      errorLogged = true
    }
  })

  client.on("connect", () => {
    errorLogged = false
    logger.info("redis connected", { client: label })
  })

  client.on("end", () => {
    errorLogged = false
  })

  return client
}

export async function initRedis(): Promise<void> {
  if (initialized) return
  initialized = true

  const existing = globalThis as Record<string, unknown>
  if (existing.__redisCommandClient && existing.__redisSubscriberClient) {
    commandClient = existing.__redisCommandClient as Redis
    subscriberClient = existing.__redisSubscriberClient as Redis
    return
  }

  commandClient = createClient("cmd")
  subscriberClient = createClient("sub")

  try {
    await Promise.race([
      Promise.all([commandClient.connect(), subscriberClient.connect()]),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error("timed out")), CONNECT_TIMEOUT_MS)),
    ])
    logger.info("redis clients ready")
  } catch (err) {
    logger.warn("redis startup connection failed; running without Redis (SSE push disabled)", { error: err })
    await disconnectClients()
  }
}

async function disconnectClients(): Promise<void> {
  const clients = [commandClient, subscriberClient].filter(Boolean)
  for (const c of clients) {
    try {
      c!.disconnect(false)
    } catch {}
  }
  commandClient = null
  subscriberClient = null
}

export async function getCommandClient(): Promise<Redis | null> {
  if (!initialized) await initRedis()
  return commandClient
}

export async function getSubscriberClient(): Promise<Redis | null> {
  if (!initialized) await initRedis()
  return subscriberClient
}

export async function createSubscriber(): Promise<Redis | null> {
  if (!initialized) await initRedis()
  if (!commandClient) return null
  return commandClient.duplicate()
}

export async function shutdownRedis(): Promise<void> {
  const clients = [commandClient, subscriberClient].filter(Boolean)
  await Promise.allSettled(clients.map((c) => c!.quit()))
  commandClient = null
  subscriberClient = null
  initialized = false
}

export function isRedisAvailable(): boolean {
  return commandClient?.status === "ready"
}
