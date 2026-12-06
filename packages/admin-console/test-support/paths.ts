import path from "node:path"
import { fileURLToPath } from "node:url"

export const ADMIN_CONSOLE_PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")

export function adminConsolePath(relative: string): string {
  return path.join(ADMIN_CONSOLE_PACKAGE_ROOT, relative)
}
