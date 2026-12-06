import { eq, type SQL } from "drizzle-orm"
import { userTable } from "#schema"
import { isUuidString } from "#lib/server/idp-directory.ts"
import { CONSOLE_SUBJECT_SPACE, type SubjectSpace } from "#lib/server/subject-space.ts"

export function subjectMatcher(subject: string, space: SubjectSpace): SQL | null {
  if (space === CONSOLE_SUBJECT_SPACE) return isUuidString(subject) ? eq(userTable.id, subject) : null
  if (space === "entra") return eq(userTable.entraObjectId, subject)
  return eq(userTable.idpUserId, subject)
}
