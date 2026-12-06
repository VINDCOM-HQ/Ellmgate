import z from "zod"

export namespace GatewayDeviceRefusals {
  export const MAX_EVENTS = 100
  export const MAX_BODY_BYTES = 64 * 1024
  export const MAX_COUNT = 1_000_000
  export const MAX_CLIENT_ID_LENGTH = 256

  export const REASONS = [
    "malformed",
    "stale_timestamp",
    "cert_invalid",
    "cert_expired",
    "wrong_subject",
    "bad_signature",
    "htu_mismatch",
    "unknown_signer",
    "replayed",
    "revoked",
    "no_device",
    "asserted",
    "attestation_stale",
  ] as const

  export const Reason = z.enum(REASONS)
  export type Reason = z.infer<typeof Reason>

  export const WOULD_REFUSE_REASONS = [
    "no_device",
    "asserted",
    "attestation_stale",
    "unknown_signer",
    "htu_mismatch",
  ] as const satisfies readonly Reason[]

  export const OUTCOMES = ["refused", "would_refuse"] as const
  export const Outcome = z.enum(OUTCOMES)
  export type Outcome = z.infer<typeof Outcome>

  export const CATEGORIES = ["no_assertion", "bad_signature", "revoked", "stale", "not_attested"] as const
  export const Category = z.enum(CATEGORIES)
  export type Category = z.infer<typeof Category>

  export const CATEGORY_OF: Readonly<Record<Reason, Category>> = {
    malformed: "bad_signature",
    stale_timestamp: "stale",
    cert_invalid: "bad_signature",
    cert_expired: "bad_signature",
    wrong_subject: "bad_signature",
    bad_signature: "bad_signature",
    htu_mismatch: "stale",
    unknown_signer: "bad_signature",
    replayed: "stale",
    revoked: "revoked",
    no_device: "no_assertion",
    asserted: "not_attested",
    attestation_stale: "not_attested",
  }

  export const CLIENT_ISSUERS = ["local", "enterprise"] as const
  export const ClientIssuer = z.enum(CLIENT_ISSUERS)
  export type ClientIssuer = z.infer<typeof ClientIssuer>

  export const Client = z.strictObject({
    issuer: ClientIssuer,
    clientId: z
      .string()
      .min(1)
      .max(MAX_CLIENT_ID_LENGTH)
      .regex(/^[\x21-\x7e]+$/),
  })
  export type Client = z.infer<typeof Client>

  const Uuid = z.string().uuid()
  const Instant = z.string().datetime()

  const wouldRefuseReasons: ReadonlySet<string> = new Set(WOULD_REFUSE_REASONS)

  export const Event = z
    .strictObject({
      userId: Uuid,
      reason: Reason,
      enrollmentId: Uuid.nullable(),
      userKeyId: Uuid.nullable(),
      occurredAt: Instant,
      outcome: Outcome,
      client: Client.optional(),
      count: z.number().int().min(1).max(MAX_COUNT),
      lastOccurredAt: Instant.optional(),
    })
    .refine((event) => event.outcome !== "would_refuse" || wouldRefuseReasons.has(event.reason), {
      message: "Only a policy reason can be a would-refuse outcome",
      path: ["outcome"],
    })
    .refine(
      (event) => event.lastOccurredAt === undefined || Date.parse(event.lastOccurredAt) >= Date.parse(event.occurredAt),
      {
        message: "The last occurrence cannot precede the first",
        path: ["lastOccurredAt"],
      },
    )
  export type Event = z.infer<typeof Event>

  export const Batch = z.strictObject({
    events: z.array(Event).min(1).max(MAX_EVENTS),
  })
  export type Batch = z.infer<typeof Batch>
}
