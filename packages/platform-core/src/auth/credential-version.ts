import z from "zod"
import { EnrollmentLifecycle } from "@vindcom/platform-core/schemas/enrollment-lifecycle"

const WHOLE_SECOND_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/

function isWholeSecondUtc(value: string): boolean {
  return WHOLE_SECOND_UTC.test(value) && !Number.isNaN(Date.parse(value))
}

function versionOf(claim: unknown): number | null {
  if (claim === undefined) return 0
  return typeof claim === "number" && Number.isSafeInteger(claim) && claim >= 0 ? claim : null
}

export namespace CredentialVersion {
  export const CLAIM = "cv"
  export const FEED_KIND = "user_credentials"

  export const Version = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)
  export const Epoch = z.string().refine(isWholeSecondUtc, { message: "Expected a whole-second UTC timestamp" })

  export const FeedEntry = z.strictObject({
    kind: z.literal(FEED_KIND),
    userId: EnrollmentLifecycle.Uuid,
    credentialVersion: Version.positive(),
    tokensValidAfter: Epoch.nullable(),
    revokedAt: EnrollmentLifecycle.Rfc3339,
  })
  export type FeedEntry = z.infer<typeof FeedEntry>

  export function consoleTokenStale(claim: unknown, current: number): boolean {
    const version = versionOf(claim)
    return version === null || version !== current
  }

  export function followerTokenStale(claim: unknown, newestKnown: number | null): boolean {
    if (newestKnown === null) return false
    const version = versionOf(claim)
    return version === null || version < newestKnown
  }

  export function epochFrom(now: Date): Date {
    return new Date(Math.ceil(now.getTime() / 1000) * 1000)
  }

  export function epochSeconds(epoch: Date): number {
    return Math.ceil(epoch.getTime() / 1000)
  }

  export function formatEpoch(epoch: Date): string {
    return new Date(epochSeconds(epoch) * 1000).toISOString().replace(".000Z", "Z")
  }

  export function idpTokenStale(issuedAtSeconds: number | undefined, epochSecondsValue: number | null): boolean {
    if (epochSecondsValue === null) return false
    if (issuedAtSeconds === undefined || !Number.isFinite(issuedAtSeconds)) return true
    return issuedAtSeconds < epochSecondsValue
  }
}
