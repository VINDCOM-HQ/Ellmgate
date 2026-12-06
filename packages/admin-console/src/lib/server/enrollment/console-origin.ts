import { ConsoleUrl } from "@vindcom/platform-core/enrollment/console-url"
import { env } from "#runtime-env"

export function canonicalConsoleUrl(): string | null {
  try {
    const configured = env().ADMIN_CONSOLE_URL
    if (!configured) return null
    const result = ConsoleUrl.canonicalise(configured)
    return result.ok ? result.url : null
  } catch {
    return null
  }
}
