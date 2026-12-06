import { consoleFetch } from "#lib/console-fetch.ts"
import { BrowserSessionPaths } from "#lib/browser-session-paths.ts"

export async function logout(reason?: string): Promise<void> {
  try {
    await consoleFetch(BrowserSessionPaths.CURRENT, { method: "DELETE" })
  } catch {}
  if (window.location.pathname !== "/login") {
    window.location.replace(`/login?reason=${encodeURIComponent(reason ?? "logout")}`)
  }
}
