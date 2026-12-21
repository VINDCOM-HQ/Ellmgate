import { delimiter, join } from "node:path"
import { launchWithPackageEnv } from "../../../scripts/dev-launch"

export const DESKTOP_DIR = join(import.meta.dir, "..")

export function tauriExecutable(binDir: string, inheritedPath: string | undefined): string {
  const found = Bun.which("tauri", { PATH: [binDir, inheritedPath ?? ""].filter(Boolean).join(delimiter) })
  if (!found) throw new Error("The Tauri CLI was not found. Run bun install in packages/desktop first.")
  return found
}

export async function runTauriDev(args: readonly string[]): Promise<number> {
  const tauri = tauriExecutable(join(DESKTOP_DIR, "node_modules", ".bin"), process.env.PATH)
  return launchWithPackageEnv(DESKTOP_DIR, [tauri, "dev", ...args])
}

if (import.meta.main) {
  process.exitCode = await runTauriDev(process.argv.slice(2))
}
