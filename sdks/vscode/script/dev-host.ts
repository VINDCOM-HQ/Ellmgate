import { join } from "node:path"
import { launchWithPackageEnv } from "../../../scripts/dev-launch"

export const VSCODE_EXTENSION_DIR = join(import.meta.dir, "..")

export function codeExecutable(inheritedPath: string | undefined): string {
  const found = Bun.which("code", { PATH: inheritedPath ?? "" })
  if (!found) {
    throw new Error(
      "The VS Code command line (code) was not found on PATH. Install it from VS Code with Shell Command: Install 'code' command in PATH.",
    )
  }
  return found
}

export function hostArguments(extensionDir: string, args: readonly string[]): string[] {
  return ["--new-window", `--extensionDevelopmentPath=${extensionDir}`, ...args]
}

export async function runDevelopmentHost(args: readonly string[]): Promise<number> {
  const code = codeExecutable(process.env.PATH)
  return launchWithPackageEnv(VSCODE_EXTENSION_DIR, [code, ...hostArguments(VSCODE_EXTENSION_DIR, args)])
}

if (import.meta.main) {
  process.exitCode = await runDevelopmentHost(process.argv.slice(2))
}
