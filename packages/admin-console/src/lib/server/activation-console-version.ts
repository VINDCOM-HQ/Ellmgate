import { License } from "@vindcom/platform-core/schemas/license"
import consolePackage from "../../../package.json" with { type: "json" }

const DEFAULT_ADMIN_CONSOLE_VERSION = consolePackage.version

export function resolveAdminConsoleVersion(raw: string | undefined = process.env.ADMIN_CONSOLE_VERSION): string {
  const trimmed = raw?.trim() ?? ""
  if (!trimmed) return DEFAULT_ADMIN_CONSOLE_VERSION
  return trimmed.slice(0, License.MAX_ADMIN_CONSOLE_VERSION_LENGTH)
}
