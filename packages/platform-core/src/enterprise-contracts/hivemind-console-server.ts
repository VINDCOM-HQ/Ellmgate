export type HiveMindOperatorPrincipal = {
  readonly tenantId: string
  readonly userId: string
  readonly email: string
}

export type HiveMindOperatorAuthority<Auth extends HiveMindOperatorPrincipal> = {
  readonly tenantId: string
  readonly actorId: string
  readonly email: string
  readonly auth: Auth
}

export type SubjectIdentityMatch = "user_id" | "idp_user_id" | "entra_object_id"

export type SubjectIdentityResolution =
  | {
      readonly ok: true
      readonly subjectId: string
      readonly matchedOn: SubjectIdentityMatch
      readonly enabled: boolean
    }
  | { readonly ok: false; readonly reason: "unresolved" | "invalid_external_subject" }

export type SubjectIdentityLookup = {
  readonly tenantId: string
  readonly externalSubjectId: string
  readonly matchDirectoryId: boolean
  readonly limit: number
}

export type SubjectIdentityCandidate = {
  readonly id: string
  readonly idpUserId: string | null
  readonly entraObjectId: string | null
  readonly enabled: boolean
}

export type HiveMindConsoleServerHost<Auth extends HiveMindOperatorPrincipal> = {
  requireRole(request: Request, role: string | readonly string[]): Promise<Auth>
  hasHiveMindEntitlement(tenantId: string): Promise<boolean>
  findSubjectCandidates(lookup: SubjectIdentityLookup): Promise<readonly SubjectIdentityCandidate[]>
  reject(status: number, message: string, code: string): never
  licenseRequired(message: string): never
}

export type HiveMindConsoleServerModule<Auth extends HiveMindOperatorPrincipal> = {
  requireOperator(request: Request): Promise<HiveMindOperatorAuthority<Auth>>
  resolveCanonicalSubjectId(input: {
    readonly tenantId: string
    readonly externalSubjectId: string
  }): Promise<SubjectIdentityResolution>
}

export type CreateHiveMindConsoleServer = <Auth extends HiveMindOperatorPrincipal>(
  host: HiveMindConsoleServerHost<Auth>,
) => HiveMindConsoleServerModule<Auth>
