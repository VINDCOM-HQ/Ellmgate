import { describe, expect, it } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import path from "node:path"
import { z } from "zod"

const ROOT = path.join(import.meta.dir, "..")
const read = (relative: string) => readFileSync(path.join(ROOT, relative), "utf8")
const json = (relative: string) => JSON.parse(read(relative))

const StepSchema = z.object({
  name: z.string().optional(),
  run: z.string().optional(),
  "working-directory": z.string().optional(),
  with: z.record(z.string(), z.unknown()).optional(),
})
const JobSchema = z.object({
  "runs-on": z.string().optional(),
  needs: z.union([z.string(), z.array(z.string())]).optional(),
  env: z.record(z.string(), z.unknown()).optional(),
  strategy: z
    .object({
      matrix: z.object({ include: z.array(z.record(z.string(), z.unknown())) }),
    })
    .optional(),
  steps: z.array(StepSchema).optional(),
})
const WorkflowSchema = z.object({ jobs: z.record(z.string(), JobSchema) })

type Step = z.infer<typeof StepSchema>

const releaseWorkflow = () =>
  WorkflowSchema.parse(Bun.YAML.parse(readFileSync(path.join(ROOT, "../../.github/workflows/desktop.yml"), "utf8")))

const buildsReleaseTui = (step: Step) =>
  step["working-directory"] === "packages/ellmgate-tui" &&
  (step.run?.includes('sh scripts/tui-edition.sh build --release --locked --target "$RUST_TARGET"') ?? false) &&
  !step.run?.includes("ELLMGATE_SKIP_ENGINE_BUNDLE")

const stagesTuiFromSidecarJob = (step: Step) =>
  /for name in [^;\n]*\bellmgate-tui\b/.test(step.run ?? "") &&
  (step.run?.includes('"$RUNNER_TEMP/windows-sidecars/$name-$RUST_TARGET.exe" "$SIDECAR_DIR/"') ?? false)

describe("Desktop installers carry the terminal client beside the engine", () => {
  it("bundles the TUI with the engine and proxy on Linux", () => {
    expect(json("src-tauri/tauri.conf.json").bundle.externalBin).toEqual([
      "sidecars/ellmgate-engine",
      "sidecars/ellmgate-netproxy",
      "sidecars/ellmgate-tui",
    ])
  })

  it("bundles the TUI with the engine, sandbox and proxy in the per-machine Windows install", () => {
    const windows = json("src-tauri/tauri.windows.conf.json")
    expect(windows.bundle.externalBin).toEqual([
      "sidecars/ellmgate-engine",
      "sidecars/ellmgate-sandbox",
      "sidecars/ellmgate-netproxy",
      "sidecars/ellmgate-tui",
    ])
    expect(windows.bundle.targets).toEqual(["msi"])
    expect(json("src-tauri/tauri.prod.conf.json").productName).toBe("Ellmgate")
  })

  it("ships the licence and the generated third-party notices with every installer", () => {
    const resources = json("src-tauri/tauri.conf.json").bundle.resources
    expect(resources).toEqual({
      "../../../licence.md": "licence.md",
      "../../../THIRD_PARTY_LICENSES": "THIRD_PARTY_LICENSES",
      "THIRD_PARTY_NOTICES.txt": "THIRD_PARTY_NOTICES.txt",
    })
    for (const source of Object.keys(resources)) {
      expect(existsSync(path.join(ROOT, "src-tauri", source))).toBe(true)
    }
    for (const overlay of ["tauri.prod.conf.json", "tauri.windows.conf.json", "tauri.macos.conf.json"]) {
      expect(json(`src-tauri/${overlay}`).bundle?.resources).toBeUndefined()
    }
  })

  it("bundles nothing on macOS, where the macOS pkg installs the binaries", () => {
    expect(json("src-tauri/tauri.macos.conf.json").bundle.externalBin).toEqual([])
  })

  it("signs macOS builds with the hardened-runtime entitlements", () => {
    const entitlements = json("src-tauri/tauri.conf.json").bundle.macOS.entitlements
    expect(entitlements).toBe("./macos/hardened-runtime.plist")
    const plist = read(path.join("src-tauri", entitlements))
    expect(plist).toContain("<key>com.apple.security.cs.allow-jit</key>")
    expect(plist).toContain("<key>com.apple.security.automation.apple-events</key>")
  })

  it("leaves the Linux packages to the packaging scripts, which install the AppStream metadata", () => {
    expect(json("src-tauri/tauri.conf.json").bundle.linux).toBeUndefined()
    expect(json("src-tauri/tauri.prod.conf.json").bundle.linux).toBeUndefined()
    const layout = readFileSync(path.join(ROOT, "../../packaging/tools/linux-layout.ts"), "utf8")
    expect(layout).toContain('target: "/usr/share/metainfo/ai.vindcom.ellmgate.metainfo.xml"')
    const metainfo = read("src-tauri/linux/ellmgate.metainfo.xml")
    for (const tag of ["<name>", "<summary>", "<description>", "<metadata_license>"]) {
      expect(metainfo).toContain(tag)
    }
    expect(metainfo).toContain("<id>ai.vindcom.ellmgate</id>")
  })

  it("launches the desktop entry the Linux packages install", () => {
    const metainfo = read("src-tauri/linux/ellmgate.metainfo.xml")
    expect(metainfo).toContain('<launchable type="desktop-id">Ellmgate.desktop</launchable>')
    expect(existsSync(path.join(ROOT, "../../packaging/linux/Ellmgate.desktop"))).toBe(true)
  })

  it("installs only into Program Files and verifies owners through the MSI fragment", () => {
    expect(existsSync(path.join(ROOT, "src-tauri/windows/installer-hooks.nsh"))).toBe(false)
    const fragment = read("src-tauri/windows/ellmgate-installer.wxs")
    expect(fragment).toContain('<SetDirectory Id="INSTALLDIR" Value="[ProgramFiles64Folder][ProductName]"')
    for (const sid of ["S-1-5-18", "S-1-5-32-544", "S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464"]) {
      expect(fragment).toContain(sid)
    }
    expect(fragment).toContain(
      "/inheritance:r /grant:r *S-1-5-18:(OI)(CI)F *S-1-5-32-544:(OI)(CI)F *S-1-5-32-545:(OI)(CI)RX /T /Q",
    )
    const setowner = fragment.split("\n").filter((line) => line.includes("/setowner"))
    expect(setowner).toHaveLength(1)
    expect(setowner[0]).toContain('<SetProperty Id="EllmgateLockSquattedLogs"')
    expect(setowner[0]).not.toContain("INSTALLDIR")
    expect(fragment).not.toContain("CurrentControlSet")
    expect(fragment.indexOf('EllmgateRestrictFolder" After')).toBeLessThan(
      fragment.indexOf('EllmgateInstallFirewall" After'),
    )
  })

  it("builds the TUI for local and debug builds except on macOS", () => {
    expect(read("scripts/stage-dev-sidecars.ts")).toContain("await buildTui(target)")
    const builders = read("scripts/sidecar/builders.ts")
    expect(builders).toContain('from "../../../../scripts/dev-sidecars"')
    expect(builders).toContain("buildSharedTui(developmentBuild(target))")
    expect(builders).not.toContain("cargo build -p")
    expect(builders).not.toContain("tui-edition.sh")
    expect(builders).toContain('sidecarPath("ellmgate-tui", target)')
    expect(builders).toContain("if (isAppleTarget(target)) return undefined")
  })

  it("builds the engine sidecar of the checked-out edition under the ellmgate-engine name", () => {
    const stage = read("scripts/stage-dev-sidecars.ts")
    expect(stage).toContain("await buildEngine(target)")
    const builders = read("scripts/sidecar/builders.ts")
    expect(builders).toContain("buildSharedEngine(developmentBuild(target))")
    expect(builders).not.toContain("engine-edition.sh")
    expect(builders).toContain('sidecarPath("ellmgate-engine", target)')
    const shared = readFileSync(path.join(ROOT, "../../scripts/dev-sidecars.ts"), "utf8")
    expect(shared).toContain('"engine-edition.sh"')
    expect(shared).toContain("sh ${script} binary")
    expect(shared).not.toContain("-p ellmgate-engine")
    expect(read("scripts/sidecar/targets.ts")).toContain("`${SIDECAR_DIR}/${name}-${target}`")
  })

  it("checks the engine sidecar edition in the release workflow", () => {
    const workflow = readFileSync(path.join(ROOT, "../../.github/workflows/desktop.yml"), "utf8")
    const build = workflow.slice(workflow.indexOf("- name: Build engine sidecar"))
    expect(build).toContain("sh scripts/engine-edition.sh build --release")
    const gate = workflow.slice(workflow.indexOf("- name: Check the engine sidecar edition"))
    expect(gate).toContain("engine-edition.sh edition")
    expect(gate).toContain("ELLMGATE_RELEASE_EDITION: ${{ vars.ELLMGATE_RELEASE_EDITION }}")
    expect(gate).toContain('EXPECTED="${ELLMGATE_RELEASE_EDITION:-')
    expect(gate).toContain('"$SIDECAR" edition')
    expect(gate).toContain("exit 1")
  })

  it("builds the TUI in the release workflow for the Windows MSI and the Linux ellmgate package", () => {
    const { jobs } = releaseWorkflow()
    const windowsTuiJobs = Object.entries(jobs).filter(
      ([, job]) => job["runs-on"]?.startsWith("windows-") && (job.steps ?? []).some(buildsReleaseTui),
    )
    expect(windowsTuiJobs).toHaveLength(1)
    const sidecarJobName = windowsTuiJobs[0]?.[0] ?? "windows TUI sidecar job"
    const sidecarJob = windowsTuiJobs[0]?.[1]
    const sidecarSteps = sidecarJob?.steps ?? []
    expect(sidecarSteps.some((step) => step.with?.sidecar === "ellmgate-tui-${{ env.RUST_TARGET }}")).toBe(true)

    const installers = jobs.installers
    expect(installers).toBeDefined()
    const needs = [installers?.needs ?? []].flat()
    expect(needs).toContain(sidecarJobName)
    const matrix = installers?.strategy?.matrix.include ?? []
    expect(matrix.map((entry) => entry.platform)).toEqual(["windows-2022"])
    expect(matrix.map((entry) => entry.rust_target)).toEqual([sidecarJob?.env?.RUST_TARGET])
    const installerSteps = installers?.steps ?? []
    expect(installerSteps.some(stagesTuiFromSidecarJob)).toBe(true)
    expect(installerSteps.some((step) => step.run?.includes("bun packaging/tools/build-msi.ts"))).toBe(true)
    const buildMsi = readFileSync(path.join(ROOT, "../../packaging/tools/build-msi.ts"), "utf8")
    expect(buildMsi).toMatch(/MSI_SIDECARS = \[[^\]]*"ellmgate-tui"/)

    const linuxCli = jobs["linux-cli"]?.steps ?? []
    expect(linuxCli.some((step) => step.run?.includes("sh packaging/linux/build-cli.sh"))).toBe(true)
    const buildCli = readFileSync(path.join(ROOT, "../../packaging/linux/build-cli.sh"), "utf8")
    expect(buildCli).not.toContain("ELLMGATE_SKIP_ENGINE_BUNDLE")
    expect(buildCli).toContain("sh scripts/tui-edition.sh build --release")
  })
})
