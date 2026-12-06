import { z } from "zod"

export const SignedEntitlementTokenSchema = z.object({
  payload: z.string().min(1).max(8192),
  signature: z.string().min(1).max(512),
  kid: z.string().min(1).max(128),
})

export type SignedEntitlementToken = z.infer<typeof SignedEntitlementTokenSchema>

export const EntitlementTokenResponseSchema = z.object({
  token: SignedEntitlementTokenSchema,
  expiresAt: z.string().datetime(),
})

export type EntitlementTokenResponse = z.infer<typeof EntitlementTokenResponseSchema>
