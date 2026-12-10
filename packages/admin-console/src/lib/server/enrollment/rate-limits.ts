import type { RateLimiter } from "@vindcom/platform-core/security/rate-limiter"
import { createLimiterSet, perHour, perMinute, type LimitKeys as SharedLimitKeys } from "#lib/server/limiter-set.ts"
import { requestClientAddress } from "#lib/server/client-address.ts"

export type LimitedAction =
  | "enroll"
  | "unenroll"
  | "revoke"
  | "user-key"
  | "relinquish"
  | "attest"
  | "gateway-refusals"
  | "gateway-heartbeat"
  | "device-policy-report"
  | "device-agent"
export type LimitBucket = "address" | "subject" | "global" | "enrollment" | "attested"

type ActionLimits = Readonly<Partial<Record<LimitBucket, RateLimiter.RateLimitConfig>>>

const LIMITS: Readonly<Record<LimitedAction, ActionLimits>> = {
  enroll: { address: perMinute(30), subject: perMinute(60), global: perMinute(600) },
  unenroll: { address: perMinute(30), subject: perMinute(10), global: perMinute(600) },
  revoke: { address: perMinute(30), subject: perMinute(30), global: perMinute(300) },
  "user-key": {
    address: perMinute(30),
    subject: perHour(10),
    enrollment: perHour(60),
    attested: perHour(30),
    global: perMinute(600),
  },
  relinquish: { address: perMinute(30), subject: perMinute(10), global: perMinute(600) },
  attest: { address: perMinute(30), subject: perMinute(10), global: perMinute(300) },
  "gateway-refusals": { address: perMinute(120), global: perMinute(600) },
  "gateway-heartbeat": { address: perMinute(30), global: perMinute(300) },
  "device-policy-report": { subject: perMinute(30), global: perMinute(300) },
  "device-agent": { address: perMinute(600), subject: perMinute(12), global: perMinute(12000) },
}

const BUCKETS: readonly LimitBucket[] = ["address", "subject", "global", "enrollment", "attested"]

export type LimitKeys = SharedLimitKeys<LimitBucket>

const allow = createLimiterSet({ prefix: "enrollment", table: LIMITS, buckets: BUCKETS })

export function allowEnrollmentRequest(action: LimitedAction, keys: LimitKeys): Promise<boolean> {
  return allow(action, keys)
}

export function trustedClientAddress(request: Request): string {
  return requestClientAddress(request)
}
