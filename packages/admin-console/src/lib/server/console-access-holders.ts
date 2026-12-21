import { and, eq, sql } from "drizzle-orm"
import { db } from "#db"
import { roleSubjectAssignmentTable, roleTable, userTable } from "#schema"
import { ApiError } from "./api-utils"
import { ConsoleAccess } from "./console-access"
import { roleAppliesToSubject } from "./role-matching"
import { readLockAcquired } from "./advisory-lock"
import { randomInt } from "node:crypto"
import { setTimeout as wait } from "node:timers/promises"
import { ReservedGroups } from "@vindcom/platform-core/security/reserved-groups"

const MANAGE_ADMIN_ROLES = "manage_admin_roles"

export namespace ConsoleAccessHolders {
  export const CODE = "console_access_last_holder"
  export const MESSAGE =
    "This change would leave nobody able to sign in to the management console. Give another active user a role with console access first."

  export const GLOBAL_ADMIN_CODE = "global_administrator_last_holder"
  export const GLOBAL_ADMIN_MESSAGE =
    "This change would leave nobody able to manage administrator roles. Give another active user the Global Administrator role first."

  export type RoleState = {
    readonly id: string
    readonly permissions: Readonly<Record<string, unknown>>
    readonly applicability: string
    readonly idpGroupIds: readonly string[]
    readonly entraGroupIds: readonly string[]
    readonly assignedSubjectIds: readonly string[]
  }

  export type UserState = {
    readonly id: string
    readonly subjectId: string
    readonly groups: readonly string[]
    readonly active: boolean
  }

  export type State = { readonly users: readonly UserState[]; readonly roles: readonly RoleState[] }

  function mergedFlags(state: State, user: UserState): Readonly<Record<string, boolean>> {
    const context = { groups: new Set(user.groups), subjectId: user.subjectId }
    return Object.fromEntries(
      state.roles
        .filter((role) => roleAppliesToSubject(role, context))
        .flatMap((role) => Object.entries(role.permissions).filter(([, value]) => value === true))
        .map(([key]) => [key, true]),
    )
  }

  function activeUsersHolding(state: State, keys: readonly string[]): readonly string[] {
    return state.users
      .filter((user) => user.active)
      .filter((user) => {
        const flags = mergedFlags(state, user)
        return keys.every((key) => flags[key] === true)
      })
      .map((user) => user.id)
  }

  export function holders(state: State): readonly string[] {
    return activeUsersHolding(state, [ConsoleAccess.PERMISSION])
  }

  export function globalAdministrators(state: State): readonly string[] {
    return activeUsersHolding(state, [ConsoleAccess.PERMISSION, MANAGE_ADMIN_ROLES])
  }

  export function leavesNone(before: State, after: State): boolean {
    return holders(before).length > 0 && holders(after).length === 0
  }

  export function leavesNoGlobalAdministrator(before: State, after: State): boolean {
    return globalAdministrators(before).length > 0 && globalAdministrators(after).length === 0
  }

  export async function load(tenantId: string): Promise<State> {
    const [users, roles, assignments] = await Promise.all([
      db()
        .select({
          id: userTable.id,
          subjectId: userTable.idpUserId,
          isOwner: userTable.isOwner,
          enabled: userTable.enabled,
          suspendedAt: userTable.suspendedAt,
          groups: userTable.idpGroupsSnapshot,
        })
        .from(userTable)
        .where(eq(userTable.tenantId, tenantId)),
      db()
        .select({
          id: roleTable.id,
          permissions: roleTable.permissions,
          applicability: roleTable.applicability,
          idpGroupIds: roleTable.idpGroupIds,
          entraGroupIds: roleTable.entraGroupIds,
        })
        .from(roleTable)
        .where(eq(roleTable.tenantId, tenantId)),
      db()
        .select({ roleId: roleSubjectAssignmentTable.roleId, subjectId: roleSubjectAssignmentTable.subjectId })
        .from(roleSubjectAssignmentTable)
        .where(and(eq(roleSubjectAssignmentTable.tenantId, tenantId), eq(roleSubjectAssignmentTable.status, "active"))),
    ])
    return {
      users: users
        .filter((user): user is typeof user & { subjectId: string } => typeof user.subjectId === "string")
        .map((user) => ({
          id: user.id,
          subjectId: user.subjectId,
          groups: ReservedGroups.forSubject({ isOwner: user.isOwner, externalGroups: user.groups }),
          active: user.enabled && user.suspendedAt === null,
        })),
      roles: roles.map((role) => ({
        id: role.id,
        permissions: (role.permissions ?? {}) as Record<string, unknown>,
        applicability: role.applicability,
        idpGroupIds: role.idpGroupIds ?? [],
        entraGroupIds: role.entraGroupIds ?? [],
        assignedSubjectIds: assignments.filter((row) => row.roleId === role.id).map((row) => row.subjectId),
      })),
    }
  }

  export type Transaction = Parameters<Parameters<ReturnType<typeof db>["transaction"]>[0]>[0]

  export const LOCK_NAMESPACE = 276

  export const BUSY_CODE = "administrator_change_in_progress"
  export const BUSY_MESSAGE = "Another change to who can administer the console is being saved. Try again in a moment."
  export const LOCK_ATTEMPTS = 60
  export const LOCK_RETRY_MS = 100

  type Attempt<T> = { readonly locked: false } | { readonly locked: true; readonly value: T }

  async function attempt<T>(tenantId: string, work: (tx: Transaction) => Promise<T>): Promise<Attempt<T>> {
    return db().transaction(async (tx): Promise<Attempt<T>> => {
      const rows = await tx.execute(
        sql`SELECT pg_try_advisory_xact_lock(hashtextextended(${tenantId}, ${LOCK_NAMESPACE})) AS locked`,
      )
      if (!readLockAcquired(rows)) return { locked: false }
      return { locked: true, value: await work(tx) }
    })
  }

  export async function serialise<T>(
    tenantId: string,
    work: (tx: Transaction) => Promise<T>,
    attemptsLeft: number = LOCK_ATTEMPTS,
  ): Promise<T> {
    const outcome = await attempt(tenantId, work)
    if (outcome.locked) return outcome.value
    if (attemptsLeft <= 1) throw new ApiError(409, BUSY_MESSAGE, BUSY_CODE)
    await wait(LOCK_RETRY_MS + randomInt(LOCK_RETRY_MS))
    return serialise(tenantId, work, attemptsLeft - 1)
  }

  export async function guard(tenantId: string, change: (state: State) => State): Promise<void> {
    const before = await load(tenantId)
    const after = change(before)
    if (leavesNone(before, after)) throw new ApiError(409, MESSAGE, CODE)
    if (leavesNoGlobalAdministrator(before, after)) throw new ApiError(409, GLOBAL_ADMIN_MESSAGE, GLOBAL_ADMIN_CODE)
  }

  export function withoutUser(userId: string): (state: State) => State {
    return (state) => ({ ...state, users: state.users.filter((user) => user.id !== userId) })
  }

  export function withoutRole(roleId: string): (state: State) => State {
    return (state) => ({ ...state, roles: state.roles.filter((role) => role.id !== roleId) })
  }

  export function withRole(next: Partial<RoleState> & { readonly id: string }): (state: State) => State {
    return (state) => ({
      ...state,
      roles: state.roles.map((role) => (role.id === next.id ? { ...role, ...next } : role)),
    })
  }
}
