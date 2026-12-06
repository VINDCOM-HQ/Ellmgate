import { tenantUserIdForSubject, type SubjectCaller } from "#lib/server/subject-user.ts"

export async function userMemoryOwnerId(auth: SubjectCaller): Promise<string | null> {
  return tenantUserIdForSubject(auth)
}
