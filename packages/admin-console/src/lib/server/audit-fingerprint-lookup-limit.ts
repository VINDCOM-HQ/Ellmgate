import { createLimiterSet, perMinute } from "#lib/server/limiter-set.ts"

export const FINGERPRINT_LOOKUPS_PER_MINUTE = 10
export const FINGERPRINT_LOOKUP_RETRY_AFTER_SECONDS = 60

type LookupBucket = "subject" | "global"

const allow = createLimiterSet<"lookup", LookupBucket>({
  prefix: "audit-fingerprint",
  table: { lookup: { subject: perMinute(FINGERPRINT_LOOKUPS_PER_MINUTE), global: perMinute(120) } },
  buckets: ["subject", "global"],
})

export function allowFingerprintLookup(tenantId: string, subject: string): Promise<boolean> {
  return allow("lookup", { subject: `${tenantId}:${subject}`, global: true })
}
