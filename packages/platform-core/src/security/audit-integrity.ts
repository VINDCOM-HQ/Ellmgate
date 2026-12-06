import { createHash } from "node:crypto"
import { Jcs } from "../util/jcs"

export const AUDIT_CHAIN_VERSION = "ellmgate-audit-chain-v1"
export const AUDIT_GENESIS_PREFIX = "ellmgate-audit-genesis-v1:"

export interface AuditSignatureInput {
  readonly tenantId: string
  readonly actorId: string
  readonly action: string
  readonly resource: string
  readonly resourceId: string | null
  readonly details: unknown
  readonly ipAddress: string | null
  readonly signedAt: string
}

export interface AuditChainRow {
  readonly chainSeq: string
  readonly prevHash: string | null
  readonly id: string
  readonly tenantId: string
  readonly actorId: string
  readonly actorEmail: string | null
  readonly action: string
  readonly resource: string
  readonly resourceId: string | null
  readonly detailsText: string | null
  readonly ipAddress: string | null
  readonly createdAtText: string
  readonly signature: string | null
  readonly signedAt: string | null
}

function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex")
}

function normaliseJson(value: unknown): unknown {
  const text = JSON.stringify(value)
  return text === undefined ? null : JSON.parse(text)
}

export function auditSignatureContent(input: AuditSignatureInput): string {
  return Jcs.canonicalize({
    v: 1,
    tenantId: input.tenantId,
    actorId: input.actorId,
    action: input.action,
    resource: input.resource,
    resourceId: input.resourceId,
    details: normaliseJson(input.details),
    ipAddress: input.ipAddress,
    signedAt: input.signedAt,
  })
}

function field(value: string | null): string {
  return value === null ? "-" : `${Buffer.byteLength(value, "utf8")}:${value}`
}

export function auditChainCanonical(row: AuditChainRow): string {
  return [
    `${AUDIT_CHAIN_VERSION}\n`,
    field(row.chainSeq),
    field(row.prevHash),
    field(row.id),
    field(row.tenantId),
    field(row.actorId),
    field(row.actorEmail),
    field(row.action),
    field(row.resource),
    field(row.resourceId),
    field(row.detailsText),
    field(row.ipAddress),
    field(row.createdAtText),
    field(row.signature),
    field(row.signedAt),
  ].join("")
}

export function auditChainRowHash(row: AuditChainRow): string {
  return sha256Hex(auditChainCanonical(row))
}

export function auditGenesisHash(tenantId: string): string {
  return sha256Hex(`${AUDIT_GENESIS_PREFIX}${tenantId}`)
}
