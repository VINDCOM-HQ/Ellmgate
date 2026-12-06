import { z } from "zod"
import type { CanaryWebhookSealer } from "@vindcom/platform-core/enterprise-contracts/security-policies"
import { StandardWebhookSecretSchema } from "@vindcom/platform-core/security/standard-webhooks"
import { encryptTenantField, readTenantField } from "#lib/server/secret-fields.ts"

const SealedWebhookSecret = z.strictObject({ canaryWebhookSecret: StandardWebhookSecretSchema })

export function createCanaryWebhookSealer(): CanaryWebhookSealer {
  return {
    seal: (tenantId, secret) =>
      encryptTenantField(
        SealedWebhookSecret.parse({ canaryWebhookSecret: secret }),
        tenantId,
        "canary_setting.webhook_secret",
      ),
    open: async (tenantId, sealed) =>
      SealedWebhookSecret.parse(await readTenantField(sealed, tenantId, {}, "canary_setting.webhook_secret"))
        .canaryWebhookSecret,
  }
}
