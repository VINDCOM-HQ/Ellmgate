import { ConfigPublisher } from "#lib/server/config-publisher.ts"

export const LICENSE_CONFIG_SOURCE = "license"

export async function announceLicenseChange(tenantId: string): Promise<void> {
  await ConfigPublisher.publishConfigChanged(tenantId, LICENSE_CONFIG_SOURCE)
}
