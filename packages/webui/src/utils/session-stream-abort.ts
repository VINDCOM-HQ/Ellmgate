export function shouldAbortStreamOnSessionChange(prevSessionId: string | null, nextSessionId: string | null): boolean {
  if (prevSessionId == null) return false
  if (prevSessionId === nextSessionId) return false
  return true
}
