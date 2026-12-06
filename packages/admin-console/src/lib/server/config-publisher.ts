import { DeviceConfigEvents } from "@vindcom/platform-core/device-api/config-events"
import { HouseTimestamp } from "@vindcom/platform-core/schemas/house-timestamp"
import { getCommandClient } from "./redis"
import { logger } from "./server-logger"

export const IDENTITY_PROVIDER_CHANGED_CHANNEL = "identity-provider:changed"

export const ConfigPublisher = {
  async publishConfigChanged(tenantId: string, source: string): Promise<void> {
    try {
      const redis = await getCommandClient()
      if (!redis) return
      const event = DeviceConfigEvents.ConfigChanged.safeParse({ source, changedAt: HouseTimestamp.of(Date.now()) })
      if (!event.success) return
      await redis.publish(`config:changed:${tenantId}`, JSON.stringify(event.data))
    } catch (error) {
      logger.error("config change notification could not be published", {
        event: "config_change_publish_failed",
        tenantId,
        source,
        error,
      })
    }
  },

  async publishIdentityProviderChanged(): Promise<void> {
    try {
      const redis = await getCommandClient()
      if (!redis) return
      await redis.publish(IDENTITY_PROVIDER_CHANGED_CHANNEL, JSON.stringify({ timestamp: Date.now() }))
    } catch (error) {
      logger.error("identity provider change notification could not be published", {
        event: "identity_provider_change_publish_failed",
        error,
      })
    }
  },
}
