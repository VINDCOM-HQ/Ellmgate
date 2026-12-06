import { createHash } from "node:crypto"
import { AgentsMd } from "@vindcom/platform-core/schemas/agents-md"

export type AgentsMdAuditSummary = {
  readonly name: string
  readonly sha256: string
  readonly bytes: number
}

export type AgentsMdTemplateAuditView = AgentsMdAuditSummary & {
  readonly id: string
  readonly description: string
  readonly isDefault: boolean
}

export function sha256Hex(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex")
}

export function auditSummary(template: {
  name: string
  content: string
  contentSha256?: string
}): AgentsMdAuditSummary {
  return {
    name: template.name,
    sha256: template.contentSha256 ?? sha256Hex(template.content),
    bytes: AgentsMd.contentByteLength(template.content),
  }
}

export function templateAuditView(template: {
  id: string
  name: string
  description: string
  content: string
  contentSha256: string
  isDefault: boolean
}): AgentsMdTemplateAuditView {
  return {
    id: template.id,
    description: template.description,
    isDefault: template.isDefault,
    ...auditSummary(template),
  }
}
