import { createHash, createPublicKey, verify as verifySignature } from "node:crypto"

export namespace DeviceAuditRecord {
  export const VERSION = 1
  export const GENESIS = "0".repeat(64)
  export const MAX_LINE_BYTES = 8192
  export const AGENT_TYPES = ["tui", "desktop", "vscode"] as const

  export type AgentType = (typeof AGENT_TYPES)[number]

  const SUFFIX = /,"sig":"([A-Za-z0-9_-]{86})"\}$/
  const PREFIX =
    /^\{"v":1,"deviceId":"([0-9a-f]{64})","agentType":"(tui|desktop|vscode)","sequence":(0|[1-9][0-9]{0,19}),"prev":"([0-9a-f]{64})","key":"([A-Za-z0-9_-]{43})","subject":(null|"[0-9a-f]{32}"),"event":\{/
  const BODY_KEYS = ["v", "deviceId", "agentType", "sequence", "prev", "key", "subject", "event"] as const
  const SUFFIX_OVERHEAD = ',"sig":"'.length + 86 + '"}'.length

  export type Fields = {
    readonly deviceId: string
    readonly agentType: AgentType
    readonly sequence: number
    readonly prev: string
    readonly key: string
    readonly subject: string | null
    readonly event: Readonly<Record<string, unknown>>
  }

  export type Problem = "malformed" | "oversized" | "bad_signature"

  export type Checked =
    | { readonly ok: true; readonly hash: string; readonly fields: Fields; readonly line: string }
    | { readonly ok: false; readonly problem: Problem }

  export type Link = "linked" | "chain_start" | "unlinked" | "chain_break" | "key_changed"

  export type ChainHead = { readonly sequence: number; readonly hash: string; readonly key: string }

  export function split(line: string): { readonly body: string; readonly signature: string } | null {
    const suffix = SUFFIX.exec(line)
    if (!suffix || line.length <= SUFFIX_OVERHEAD) return null
    return { body: `${line.slice(0, line.length - SUFFIX_OVERHEAD)}}`, signature: suffix[1] ?? "" }
  }

  export function hashOf(body: string): string {
    return createHash("sha256").update(body, "utf8").digest("hex")
  }

  function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value)
  }

  function parseBody(body: string): Fields | null {
    const prefix = PREFIX.exec(body)
    if (!prefix) return null
    const [, deviceId, agentType, sequenceText, prev, key, subjectText] = prefix
    const sequence = Number(sequenceText)
    if (!Number.isSafeInteger(sequence)) return null
    const parsed: unknown = (() => {
      try {
        return JSON.parse(body)
      } catch {
        return null
      }
    })()
    if (!isRecord(parsed)) return null
    const keys = Object.keys(parsed)
    if (keys.length !== BODY_KEYS.length || BODY_KEYS.some((name, index) => keys[index] !== name)) return null
    const subject = subjectText === "null" ? null : (subjectText ?? "").slice(1, -1)
    const event = parsed.event
    const consistent =
      parsed.v === VERSION &&
      parsed.deviceId === deviceId &&
      parsed.agentType === agentType &&
      parsed.sequence === sequence &&
      parsed.prev === prev &&
      parsed.key === key &&
      parsed.subject === subject &&
      isRecord(event)
    if (!consistent || !isRecord(event)) return null
    return {
      deviceId: deviceId ?? "",
      agentType: (agentType ?? "tui") as AgentType,
      sequence,
      prev: prev ?? "",
      key: key ?? "",
      subject,
      event,
    }
  }

  export function signatureHolds(body: string, signature: string, key: string): boolean {
    try {
      const publicKey = createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: key }, format: "jwk" })
      return verifySignature(null, Buffer.from(body, "utf8"), publicKey, Buffer.from(signature, "base64url"))
    } catch {
      return false
    }
  }

  export function check(line: string): Checked {
    if (Buffer.byteLength(line, "utf8") > MAX_LINE_BYTES) return { ok: false, problem: "oversized" }
    const parts = split(line)
    if (!parts) return { ok: false, problem: "malformed" }
    const fields = parseBody(parts.body)
    if (!fields) return { ok: false, problem: "malformed" }
    if (!signatureHolds(parts.body, parts.signature, fields.key)) return { ok: false, problem: "bad_signature" }
    return { ok: true, hash: hashOf(parts.body), fields, line }
  }

  export function link(previous: ChainHead | null, current: Pick<Fields, "sequence" | "prev" | "key">): Link {
    if (previous !== null && previous.key !== current.key) return "key_changed"
    if (current.prev === GENESIS) return "chain_start"
    if (previous === null || previous.sequence !== current.sequence - 1) return "unlinked"
    return previous.hash === current.prev ? "linked" : "chain_break"
  }
}
