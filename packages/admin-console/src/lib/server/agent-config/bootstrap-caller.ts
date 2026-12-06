import { and, eq } from "drizzle-orm"
import { db } from "#db"
import { userTable } from "#schema"
import { ApiError } from "#lib/server/api-utils.ts"
import { provisionAgentCaller } from "#lib/server/agent-caller.ts"
import { assignPrimaryDepartment, resolveDepartmentFromIdpGroups } from "#lib/server/department-utils.ts"
import { subjectMatcher } from "#lib/server/subject-matcher.ts"
import type { SubjectSpace } from "#lib/server/subject-space.ts"

export async function findBootstrapCaller(
  tenantId: string,
  subject: string,
  space: SubjectSpace | undefined,
): Promise<typeof userTable.$inferSelect | undefined> {
  if (space === undefined) throw new ApiError(401, "Authentication failed")
  const matcher = subjectMatcher(subject, space)
  if (matcher === null) return undefined
  const users = await db()
    .select()
    .from(userTable)
    .where(and(eq(userTable.tenantId, tenantId), matcher))
    .limit(1)
  return users[0]
}

export type BootstrapCaller = {
  readonly subject: string
  readonly email: string
  readonly groups: readonly string[]
}

type ProvisionedUser = { readonly id: string }

export type BootstrapProvisioning<U extends ProvisionedUser> = {
  readonly provision: (tenantId: string, caller: { readonly subject: string; readonly email: string }) => Promise<U>
  readonly departmentFor: (tenantId: string, groups: readonly string[]) => Promise<string | null>
  readonly assign: (input: {
    readonly tenantId: string
    readonly userId: string
    readonly departmentId: string
    readonly source: "idp_rule"
  }) => Promise<unknown>
}

const PROVISIONING: BootstrapProvisioning<typeof userTable.$inferSelect> = {
  provision: (tenantId, caller) => provisionAgentCaller(tenantId, caller),
  departmentFor: resolveDepartmentFromIdpGroups,
  assign: (input) => assignPrimaryDepartment(input),
}

export async function provisionCallerWith<U extends ProvisionedUser>(
  tenantId: string,
  caller: BootstrapCaller,
  deps: BootstrapProvisioning<U>,
): Promise<U> {
  const user = await deps.provision(tenantId, { subject: caller.subject, email: caller.email })
  const departmentId = caller.groups.length === 0 ? null : await deps.departmentFor(tenantId, caller.groups)
  if (departmentId !== null) await deps.assign({ tenantId, userId: user.id, departmentId, source: "idp_rule" })
  return user
}

export function provisionBootstrapCaller(
  tenantId: string,
  caller: BootstrapCaller,
): Promise<typeof userTable.$inferSelect> {
  return provisionCallerWith(tenantId, caller, PROVISIONING)
}
