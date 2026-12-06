export function isForcedDarkPath(pathname: string): boolean {
  if (pathname === "/login" || pathname.startsWith("/login/")) return true
  if (pathname === "/setup" || pathname.startsWith("/setup/")) return true
  return false
}
