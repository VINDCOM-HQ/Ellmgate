import type { AuditActorView } from "#lib/utils/audit-display.ts"
import { SYSTEM_AUDIT_ACTOR_ID } from "./audit-constants"

export type AuditActorColumns = {
  readonly actorId: string
  readonly actorEmail: string | null
}

const SYSTEM_LABEL = "System"
const SHORT_ID_LENGTH = 8

function attributable(actorId: string, tenantId: string): boolean {
  return actorId !== tenantId && actorId !== SYSTEM_AUDIT_ACTOR_ID
}

export function auditActorView(row: AuditActorColumns, tenantId: string): AuditActorView {
  const id = attributable(row.actorId, tenantId) ? row.actorId : null
  const email = row.actorEmail && row.actorEmail.length > 0 ? row.actorEmail : null
  if (email) return { id, label: email }
  return { id, label: id === null ? SYSTEM_LABEL : `${id.slice(0, SHORT_ID_LENGTH)}...` }
}
