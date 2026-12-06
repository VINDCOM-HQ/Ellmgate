export type SubjectSpace = "console" | "entra" | "idp"

export const CONSOLE_SUBJECT_SPACE = "console" satisfies SubjectSpace

const ENTRA_PROVIDER = "entra"

export function idpSubjectSpace(provider: string | undefined): SubjectSpace {
  return provider === ENTRA_PROVIDER ? "entra" : "idp"
}

export function configuredIdpSubjectSpace(ssoEnv: () => Record<string, string | undefined>): SubjectSpace {
  return idpSubjectSpace(ssoEnv().SSO_PROVIDER)
}
