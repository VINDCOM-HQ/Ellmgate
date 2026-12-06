import { UserAgent } from "@vindcom/platform-core/http/user-agent"
import { resolveAdminConsoleVersion } from "./activation-console-version"

export function consoleUserAgent(component: string): string {
  return UserAgent.of(component, resolveAdminConsoleVersion())
}
