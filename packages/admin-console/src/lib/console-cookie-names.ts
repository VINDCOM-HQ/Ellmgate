export namespace ConsoleCookieNames {
  export const SECURE_SESSION = "__Host-session"
  export const SECURE_CSRF = "__Host-csrf"
  export const LOCAL_SESSION = "__session"
  export const LOCAL_CSRF = "__csrf"
  export const ALL: readonly string[] = [SECURE_SESSION, SECURE_CSRF, LOCAL_SESSION, LOCAL_CSRF]

  export function session(secure: boolean): string {
    return secure ? SECURE_SESSION : LOCAL_SESSION
  }

  export function csrf(secure: boolean): string {
    return secure ? SECURE_CSRF : LOCAL_CSRF
  }

  export function valueFrom(cookieHeader: string | null | undefined, name: string): string | null {
    const prefix = `${name}=`
    const found = (cookieHeader ?? "")
      .split(";")
      .map((part) => part.trim())
      .find((part) => part.startsWith(prefix))
    const value = found?.slice(prefix.length) ?? ""
    return value.length > 0 ? value : null
  }

  export function presentIn(cookieHeader: string | null | undefined, names: readonly string[]): boolean {
    return names.some((name) => valueFrom(cookieHeader, name) !== null)
  }
}
