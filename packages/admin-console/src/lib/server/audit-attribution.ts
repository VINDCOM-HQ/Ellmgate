import { findAgentCallerUser } from "./agent-caller"
import { SYSTEM_AUDIT_ACTOR_ID } from "./audit-constants"
import { logger } from "./server-logger"
import { CONSOLE_SUBJECT_SPACE, type SubjectSpace } from "./subject-space"

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export namespace AuditAttribution {
  export interface Actor {
    readonly actorId: string
    readonly subject?: string
  }

  async function knownUserId(tenantId: string, subject: string, space: SubjectSpace): Promise<string | null> {
    try {
      return (await findAgentCallerUser(tenantId, subject, space))?.id ?? null
    } catch (error) {
      logger.warn("audit actor lookup failed; recording the subject only", {
        tenantId,
        errorName: error instanceof Error ? error.name : "unknown",
      })
      return null
    }
  }

  function unresolvedActorId(subject: string, space: SubjectSpace | undefined): string {
    const subjectIsUserId = space === undefined || space === CONSOLE_SUBJECT_SPACE
    return subjectIsUserId && UUID_PATTERN.test(subject) ? subject : SYSTEM_AUDIT_ACTOR_ID
  }

  export async function of(
    tenantId: string,
    subject: string | undefined,
    space: SubjectSpace | undefined,
  ): Promise<Actor> {
    if (!subject || subject.trim().length === 0) return { actorId: SYSTEM_AUDIT_ACTOR_ID }
    const userId = space === undefined ? null : await knownUserId(tenantId, subject, space)
    const actorId = userId ?? unresolvedActorId(subject, space)
    return actorId === subject ? { actorId } : { actorId, subject }
  }

  export function subjectDetail(actor: Actor): { subject?: string } {
    return actor.subject === undefined ? {} : { subject: actor.subject }
  }
}
