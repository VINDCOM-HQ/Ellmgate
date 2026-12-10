import { generateKeyPairSync, sign, type KeyObject } from "node:crypto"
import { DeviceAuditRecord } from "@vindcom/platform-core/security/device-audit-record"
import { AuditReport } from "@vindcom/platform-core/device-api/audit-report"

export type SignedTestRecord = {
  readonly line: string
  readonly hash: string
  readonly sequence: number
  readonly prev: string
}

export type DeviceAuditTestSigner = {
  readonly key: string
  readonly deviceId: string
  readonly agentType: DeviceAuditRecord.AgentType
  readonly record: (sequence: number, prev: string, event: Readonly<Record<string, unknown>>) => SignedTestRecord
  readonly chain: (
    firstSequence: number,
    prev: string,
    events: ReadonlyArray<Readonly<Record<string, unknown>>>,
  ) => SignedTestRecord[]
  readonly signReport: (body: AuditReport.Body) => AuditReport.Body
}

function publicKeyText(publicKey: KeyObject): string {
  const jwk = publicKey.export({ format: "jwk" })
  if (typeof jwk.x !== "string") throw new Error("the test key has no public component")
  return jwk.x
}

export function createDeviceAuditSigner(
  deviceId: string,
  agentType: DeviceAuditRecord.AgentType = "tui",
): DeviceAuditTestSigner {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519")
  const key = publicKeyText(publicKey)
  const record = (sequence: number, prev: string, event: Readonly<Record<string, unknown>>): SignedTestRecord => {
    const body = JSON.stringify({ v: 1, deviceId, agentType, sequence, prev, key, subject: null, event })
    const signature = sign(null, Buffer.from(body, "utf8"), privateKey).toString("base64url")
    return {
      line: `${body.slice(0, -1)},"sig":"${signature}"}`,
      hash: DeviceAuditRecord.hashOf(body),
      sequence,
      prev,
    }
  }
  const chain = (
    firstSequence: number,
    prev: string,
    events: ReadonlyArray<Readonly<Record<string, unknown>>>,
  ): SignedTestRecord[] =>
    events.reduce<SignedTestRecord[]>((records, event, index) => {
      const previous = records.at(-1)
      return [...records, record(firstSequence + index, previous ? previous.hash : prev, event)]
    }, [])
  const signReport = (body: AuditReport.Body): AuditReport.Body => {
    const text = AuditReport.signedText(body)
    if (text === null) throw new Error("the report cannot be signed")
    return { ...body, signature: sign(null, Buffer.from(text, "utf8"), privateKey).toString("base64url") }
  }
  return { key, deviceId, agentType, record, chain, signReport }
}
