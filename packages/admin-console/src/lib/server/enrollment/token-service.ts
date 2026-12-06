import { randomUUID } from "node:crypto"
import { EnrollmentProtocol } from "@vindcom/platform-core/enrollment/protocol"
import { EnrollmentToken } from "@vindcom/platform-core/schemas/enrollment-token"
import { db } from "#db"
import { enrollmentTokenTable } from "#schema"
import { sealEnrollmentKey } from "./enrollment-key"

type TokenRow = typeof enrollmentTokenTable.$inferSelect

export type CreateTokenInput = {
  readonly tenantId: string
  readonly createdBy: string
  readonly createdByEmail: string | null
  readonly request: EnrollmentToken.Create
  readonly consoleUrl: string
  readonly now: Date
}

export type CreatedToken = { readonly row: TokenRow; readonly token: string; readonly enrollmentLink: string }

export function tokenLimits(request: EnrollmentToken.Create, now: Date) {
  if (request.tokenClass === "link") {
    return {
      maxActivations: 1,
      hourlyCap: null,
      expiresAt: new Date(now.getTime() + EnrollmentProtocol.LINK_TOKEN_TTL_SECONDS * 1000),
    }
  }
  return {
    maxActivations: request.maxActivations,
    hourlyCap: request.hourlyCap,
    expiresAt: new Date(now.getTime() + request.expiresInHours * 3_600_000),
  }
}

export function tokenStatus(
  row: {
    readonly revoked: boolean
    readonly expiresAt: Date | null
    readonly maxActivations: number
    readonly activationCount: number
  },
  now: Date,
): EnrollmentToken.Status {
  if (row.revoked) return "revoked"
  if (!row.expiresAt || row.expiresAt.getTime() <= now.getTime()) return "expired"
  if (row.activationCount >= row.maxActivations) return "exhausted"
  return "active"
}

export function toTokenInfo(row: TokenRow, deviceCount: number): EnrollmentToken.Info {
  return {
    id: row.id,
    tenantId: row.tenantId,
    tokenClass: row.tokenClass,
    label: row.label,
    maxActivations: row.maxActivations,
    activationCount: row.activationCount,
    deviceCount,
    hourlyCap: row.hourlyCap,
    expiresAt: row.expiresAt?.toISOString() ?? null,
    revoked: row.revoked,
    makRequirement: row.makRequirement,
    usageAlertedAt: row.usageAlertedAt?.toISOString() ?? null,
    createdBy: row.createdBy,
    createdByEmail: row.createdByEmail,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }
}

export async function createEnrollmentToken(input: CreateTokenInput): Promise<CreatedToken> {
  const id = randomUUID()
  const secret = EnrollmentProtocol.generateSecret()
  const key = await EnrollmentProtocol.deriveEnrollmentKey(secret)
  const enrollmentKeyEnc = await sealEnrollmentKey(input.tenantId, id, key)
  const limits = tokenLimits(input.request, input.now)
  const [row] = await db()
    .insert(enrollmentTokenTable)
    .values({
      id,
      tenantId: input.tenantId,
      tokenClass: input.request.tokenClass,
      enrollmentKeyEnc,
      label: input.request.label,
      maxActivations: limits.maxActivations,
      hourlyCap: limits.hourlyCap,
      expiresAt: limits.expiresAt,
      makRequirement: input.request.tokenClass === "bulk" ? (input.request.makRequirement ?? "optional") : "optional",
      createdBy: input.createdBy,
      createdByEmail: input.createdByEmail,
      createdAt: input.now,
      updatedAt: input.now,
    })
    .returning()
  if (!row) throw new Error("Enrolment token insert returned no row")
  const token = EnrollmentProtocol.formatToken(id, secret)
  return { row, token, enrollmentLink: EnrollmentProtocol.enrollmentLink(input.consoleUrl, token) }
}
