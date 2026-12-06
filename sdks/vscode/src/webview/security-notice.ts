import type { EngineFrame } from "../panel/protocol"

type SecurityFrame = Extract<EngineFrame, { event: "session.dlp.redacted" | "session.secret.detected" }>

const POLICY_UNREADABLE_NOTICE = "The security policy could not be read, so this message was not sent."

export function securityNotice(frame: SecurityFrame): string | undefined {
  if (frame.event === "session.dlp.redacted") {
    const count = frame.data.redactionCount
    if (count <= 0) return undefined
    return count === 1
      ? "1 sensitive value was redacted by policy before this reached the model."
      : `${count} sensitive values were redacted by policy before this reached the model.`
  }
  if (frame.data.reason === "policy_unreadable") return POLICY_UNREADABLE_NOTICE
  const lines = frame.data.findings.map((finding) => finding.line)
  if (lines.length === 0) return undefined
  const lead = frame.data.blocked ? "This message was not sent" : "Check this message"
  return `${lead}: a possible secret or restricted text was found on line ${Math.min(...lines)}.`
}
