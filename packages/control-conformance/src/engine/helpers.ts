import { copyFileSync, existsSync, mkdirSync } from "node:fs"
import { join } from "node:path"
import { childEnv, run } from "../stack/processes"
import { cargoBinaryOutputs, executableName, verifiedBuild, verifiedBuildPath } from "../stack/verified-build"

export type EngineHelper = {
  readonly bin: string
  readonly manifest: string
  readonly platforms: readonly NodeJS.Platform[]
}

export const ENGINE_HELPERS: readonly EngineHelper[] = [
  { bin: "ellmgate-sandbox", manifest: join("packages", "sandbox-win", "Cargo.toml"), platforms: ["win32"] },
  {
    bin: "ellmgate-netproxy",
    manifest: join("packages", "sandbox-netproxy", "Cargo.toml"),
    platforms: ["win32", "linux", "darwin"],
  },
]

export const SANDBOX_HELPER = "ellmgate-sandbox"

export function helpersFor(platform: NodeJS.Platform = process.platform): readonly EngineHelper[] {
  return ENGINE_HELPERS.filter((helper) => helper.platforms.includes(platform))
}

export function helperBuildArgs(repoRoot: string, helper: EngineHelper): string[] {
  return ["cargo", "build", "--locked", "--manifest-path", join(repoRoot, helper.manifest), "--bin", helper.bin]
}

export function verifiedHelper(stateDir: string, bin: string, platform: NodeJS.Platform = process.platform): string {
  return verifiedBuildPath(stateDir, bin, [], platform)
}

export function buildEngineHelpers(input: {
  readonly repoRoot: string
  readonly stateDir: string
  readonly targetDir: string
  readonly platform?: NodeJS.Platform
}): readonly string[] {
  const env = childEnv({ CARGO_TARGET_DIR: input.targetDir })
  return helpersFor(input.platform).map((helper) =>
    verifiedBuild({
      label: helper.bin,
      targetBinary: join(input.targetDir, "debug", executableName(helper.bin)),
      staleOutputs: () => cargoBinaryOutputs(input.targetDir, helper.bin),
      copyTo: verifiedHelper(input.stateDir, helper.bin),
      build: () => {
        const result = run(helperBuildArgs(input.repoRoot, helper), input.repoRoot, env)
        if (!result.ok) throw new Error(`cargo build of ${helper.bin} failed:\n${result.output.slice(-4000)}`)
      },
      missingFeatures: () => [],
    }),
  )
}

export function stageHelpers(stateDir: string, dir: string, platform: NodeJS.Platform = process.platform): void {
  mkdirSync(dir, { recursive: true })
  for (const helper of helpersFor(platform)) {
    const built = verifiedHelper(stateDir, helper.bin, platform)
    if (!existsSync(built))
      throw new Error(`the engine helper ${helper.bin} has not been built and verified in this run`)
    copyFileSync(built, join(dir, executableName(helper.bin, platform)))
  }
}
