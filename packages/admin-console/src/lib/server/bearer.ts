const BEARER = /^Bearer\s+(\S.*)$/i
const DPOP = /^DPoP\s+(\S.*)$/i

export function bearerFromAuthorization(header: string | null | undefined): string | null {
  return BEARER.exec(header?.trim() ?? "")?.[1] ?? null
}

export function presentedBearer(request: Request): string | null {
  return bearerFromAuthorization(request.headers.get("authorization"))
}

export function presentedDpopToken(request: Request): string | null {
  return DPOP.exec(request.headers.get("authorization")?.trim() ?? "")?.[1] ?? null
}
