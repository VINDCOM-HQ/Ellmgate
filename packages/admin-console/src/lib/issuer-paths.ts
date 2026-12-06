export namespace IssuerPaths {
  export const API_PREFIX = "/api/oidc"

  export function isIssuerPath(pathname: string): boolean {
    return pathname === API_PREFIX || pathname.startsWith(`${API_PREFIX}/`)
  }
}
