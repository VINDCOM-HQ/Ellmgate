export type RoleSubjectSource = {
  readonly userId: string
  readonly roleSubjectId?: string
}

export function roleSubjectOf(auth: RoleSubjectSource): string {
  return auth.roleSubjectId ?? auth.userId
}
