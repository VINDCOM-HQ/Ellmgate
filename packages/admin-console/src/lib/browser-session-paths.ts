export namespace BrowserSessionPaths {
  export const COLLECTION = "/api/v1/browser-sessions"
  export const CURRENT = `${COLLECTION}/current`
  export const REFRESHES = `${CURRENT}/refreshes`
  export const PASSWORD = "/api/v1/me/password"
  export const SETUP = "/api/v1/setup"
  export const SIGN_IN_SETTINGS = "/api/v1/sign-in-settings"

  const SIGN_IN_FAMILY: ReadonlySet<string> = new Set([COLLECTION, CURRENT, REFRESHES, PASSWORD, SETUP])

  export const PRE_SESSION: ReadonlySet<string> = new Set([COLLECTION, CURRENT, REFRESHES, SETUP])

  export function isSignInFamily(pathname: string): boolean {
    return SIGN_IN_FAMILY.has(pathname)
  }
}
