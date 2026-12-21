import { describe, expect, it } from "bun:test"
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs"
import path from "node:path"
import { REPO_ROOT } from "@ellmgate-ai/script"
import { z } from "zod"
import { createScratchDirSync, removeScratchDirSync } from "../../packages/platform-core/src/testing/scratch-dir"
import { tauriBuildArgs } from "./build-msi"

const Step = z.object({
  id: z.string().optional(),
  name: z.string().optional(),
  uses: z.string().optional(),
  run: z.string().optional(),
  "working-directory": z.string().optional(),
  if: z.string().optional(),
  with: z.record(z.string(), z.unknown()).optional(),
  env: z.record(z.string(), z.unknown()).optional(),
})
const MatrixEntry = z
  .object({
    distro: z.string(),
    image: z.string(),
    format: z.enum(["deb", "rpm"]),
    desktop: z.boolean(),
    legacy: z.boolean(),
  })
  .strict()
const Job = z.object({
  name: z.string().optional(),
  if: z.string().optional(),
  needs: z.union([z.string(), z.array(z.string())]).optional(),
  "runs-on": z.string(),
  permissions: z.record(z.string(), z.string()).optional(),
  outputs: z.record(z.string(), z.string()).optional(),
  env: z.record(z.string(), z.string()).optional(),
  strategy: z.object({ matrix: z.object({ include: z.array(z.unknown()) }) }).optional(),
  steps: z.array(Step),
})
const Workflow = z.object({ jobs: z.record(z.string(), Job) })

const text = readFileSync(path.join(REPO_ROOT, ".github/workflows/desktop.yml"), "utf8")
const workflow = Workflow.parse(Bun.YAML.parse(text))
const job = (id: string) => {
  const found = workflow.jobs[id]
  if (!found) throw new Error(`desktop.yml has no ${id} job`)
  return found
}
const needs = (id: string) => [job(id).needs ?? []].flat()
const steps = (id: string) => job(id).steps
const runs = (id: string) =>
  steps(id)
    .map((step) => step.run ?? "")
    .join("\n")
const uploads = (id: string) =>
  steps(id)
    .filter((step) => step.uses?.startsWith("actions/upload-artifact@"))
    .map((step) => String(step.with?.name))
const DIGEST = /^[a-z0-9./-]+:[\w.-]+@sha256:[a-f0-9]{64}$/
const LINUX_JOBS = [
  "linux-cli",
  "linux-desktop-ui",
  "linux-desktop",
  "linux-packages",
  "linux-install-test",
  "linux-apparmor-test",
]
const RELEASE_CONDITION = "startsWith(github.ref, 'refs/tags/desktop-v') || inputs.release || inputs.version != ''"

describe("Desktop installer sidecars", () => {
  it("verifies the binaries from this run before assembling the Windows and macOS installers", () => {
    for (const [producer, consumer, assembly] of [
      ["windows-sidecars", "installers", "Build the Windows MSI"],
      ["macos-sidecars", "macos-build", "Pack the unsigned app and binaries"],
    ]) {
      expect(needs(consumer)).toContain(producer)
      expect(job(consumer).if).toBe(job(producer).if)
      expect(job(producer).outputs?.manifest_sha256).toBe("${{ steps.sidecar-digest.outputs.manifest_sha256 }}")
      const artifact = producer + "-${{ github.sha }}"
      expect(uploads(producer)).toContain(artifact)

      const collect = steps(consumer).findIndex((step) => step.with?.name === artifact)
      const verify = steps(consumer).findIndex((step) => step.name === "Verify the sidecar checksums before packaging")
      const pack = steps(consumer).findIndex((step) => step.name === assembly)
      expect(collect).toBeGreaterThanOrEqual(0)
      expect(verify).toBeGreaterThan(collect)
      expect(pack).toBeGreaterThan(verify)
      expect(steps(consumer)[verify]?.env?.SIDECAR_MANIFEST_SHA256).toBe(
        "${{ needs." + producer + ".outputs.manifest_sha256 }}",
      )
      expect(steps(consumer)[verify]?.run).toContain("-c SHA256SUMS")
    }
  })
})

describe("Linux release jobs", () => {
  it("run only for a release, with read-only contents", () => {
    for (const id of LINUX_JOBS) {
      expect(job(id).if).toBe(RELEASE_CONDITION)
      expect(job(id).permissions).toEqual({ contents: "read" })
    }
  })

  it("build the engine, TUI and netproxy in a digest-pinned AlmaLinux 8 container for glibc 2.28", () => {
    const image = job("linux-cli").env?.LINUX_CLI_BUILD_IMAGE ?? ""
    expect(image).toMatch(DIGEST)
    expect(image.startsWith("almalinux:8.")).toBe(true)
    expect(runs("linux-cli")).toContain('"$LINUX_CLI_BUILD_IMAGE"')
    expect(runs("linux-cli")).toContain("sh packaging/linux/build-cli.sh")
    expect(readFileSync(path.join(REPO_ROOT, "packaging/linux/build-cli.sh"), "utf8")).toContain("GLIBC_FLOOR=2.28")
  })

  it("checks the engine edition of the Linux build", () => {
    const gate = steps("linux-cli").find((step) => step.name === "Check the Linux engine edition")
    expect(gate?.run).toContain("engine-edition.sh edition")
    expect(gate?.run).toContain('"$RUNNER_TEMP/linux-cli/ellmgate-engine" edition')
    expect(gate?.run).toContain("exit 1")
  })

  it("builds the Desktop binary on Ubuntu 22.04 and holds it to glibc 2.35", () => {
    expect(job("linux-desktop")["runs-on"]).toBe("ubuntu-22.04")
    expect(job("linux-desktop").env?.DESKTOP_GLIBC_FLOOR).toBe("2.35")
    expect(runs("linux-desktop")).toContain("--no-bundle")
    expect(runs("linux-desktop")).toContain('sh packaging/linux/check-glibc.sh "$DESKTOP_GLIBC_FLOOR"')
  })

  it("packs the base package in both formats and the Desktop as a deb only", () => {
    expect(needs("linux-packages")).toEqual(["linux-cli", "linux-desktop"])
    const script = runs("linux-packages")
    expect(script).toContain("--formats deb,rpm --packages base")
    expect(script).toContain("--formats deb --packages desktop")
    expect(script).not.toContain("--desktop-build")
    expect(script).not.toMatch(/--formats [a-z,]*rpm[a-z,]* --packages [a-z,]*desktop/)
    expect(uploads("linux-packages")).toEqual([
      "linux-legacy-layout-x64",
      "linux-previous-split-x64",
      "ellmgate-packages-linux-x64-base-deb-${{ github.sha }}",
      "ellmgate-packages-linux-x64-base-rpm-${{ github.sha }}",
      "ellmgate-packages-linux-x64-desktop-deb-${{ github.sha }}",
    ])
  })

  it("has no Desktop build or package for RHEL and no WebView runtime", () => {
    expect(Object.keys(workflow.jobs).filter((id) => /el\d|webview|runtime/i.test(id))).toEqual([])
    expect(text).not.toMatch(/linux-desktop-el|webview-runtime|WEBVIEW_RUNTIME|ellmgate-desktop-\*\.el|--desktop-build/)
    expect(text).not.toMatch(/ellmgate-desktop[^\n]*\.rpm/)
    expect(existsSync(path.join(REPO_ROOT, ".github/workflows/webview-runtime.yml"))).toBe(false)
    expect(existsSync(path.join(REPO_ROOT, "packaging/linux/build-desktop.sh"))).toBe(false)
    expect(existsSync(path.join(REPO_ROOT, "packaging/linux/webview-runtime"))).toBe(false)
    const workflows = path.join(REPO_ROOT, ".github/workflows")
    const mentions = readdirSync(workflows)
      .filter((name) => /\.ya?ml$/.test(name))
      .filter((name) =>
        /webview-runtime|WEBVIEW_RUNTIME_RUNNER|linux-desktop-el/.test(
          readFileSync(path.join(workflows, name), "utf8"),
        ),
      )
    expect(mentions).toEqual([])
  })

  it("keeps the base rpm glob from matching ellmgate-desktop", () => {
    const base = steps("linux-packages").find((step) => step.name === "Keep ellmgate rpm")
    expect(String(base?.with?.path)).toContain("ellmgate-[0-9]*.x86_64.rpm*")
    const deb = steps("linux-packages").find((step) => step.name === "Keep ellmgate deb")
    expect(String(deb?.with?.path)).toContain("ellmgate_*_amd64.deb*")
  })

  it("keeps the single-package and previous split test layouts out of the release bundle", () => {
    for (const name of ["linux-legacy-layout-x64", "linux-previous-split-x64"]) {
      const fixture = steps("linux-packages").find((step) => step.with?.name === name)
      expect(fixture?.with?.["retention-days"]).toBe(1)
      expect(name.startsWith("ellmgate-packages-")).toBe(false)
    }
    expect(runs("linux-packages")).toContain("bun packaging/tools/previous-linux-packages.ts")
    expect(runs("linux-packages")).toContain('--out "$RUNNER_TEMP/previous"')
  })

  it("feeds the packages and the install tests into the release job", () => {
    expect(needs("supply-chain")).toEqual([
      "installers",
      "macos-pkg",
      "linux-packages",
      "linux-install-test",
      "linux-apparmor-test",
    ])
    const collect = steps("supply-chain").find((step) => step.uses?.startsWith("actions/download-artifact@"))
    expect(collect?.with?.pattern).toBe("ellmgate-packages-*-${{ github.sha }}")
    expect(runs("supply-chain")).toContain('sh packaging/linux/check-release-assets.sh "$RUNNER_TEMP/assets"')
  })

  it("never sets the dynamic loader search path", () => {
    const loaderPath = ["LD", "LIBRARY", "PATH"].join("_")
    expect(text).not.toContain(loaderPath)
  })

  it("adds no signing step", () => {
    for (const id of LINUX_JOBS) expect(runs(id)).not.toMatch(/gpg|rpmsign|debsign|dpkg-sig/)
  })
})

describe("Debian and Ubuntu Desktop build", () => {
  it("leaves the only Linux Desktop build on Ubuntu 22.04", () => {
    expect(job("linux-desktop")["runs-on"]).toBe("ubuntu-22.04")
    expect(uploads("linux-desktop")).toEqual(["linux-desktop-binary-x64"])
  })

  it("installs util-linux before dropping to the source owner with setpriv in the AlmaLinux 8 CLI build", () => {
    const source = readFileSync(path.join(REPO_ROOT, "packaging/linux/build-cli.sh"), "utf8")
    const installs = source.slice(0, source.indexOf("exec setpriv"))
    expect(installs.split("\n").some((line) => /dnf install .*util-linux|^\s+.*util-linux$/.test(line))).toBe(true)
  })
})

describe("Desktop web UI for the Linux Desktop builds", () => {
  const UI_DIGEST = "${{ needs.linux-desktop-ui.outputs.ui_sha256 }}"
  const UI_ARTIFACT = "linux-desktop-ui-${{ github.sha }}"
  const SKIP_HOOK = `--config '${JSON.stringify({ build: { beforeBuildCommand: null } })}'`
  const tauriConfig = z
    .object({ build: z.object({ beforeBuildCommand: z.string(), frontendDist: z.string() }) })
    .parse(JSON.parse(readFileSync(path.join(REPO_ROOT, "packages/desktop/src-tauri/tauri.conf.json"), "utf8")))
  const indexOf = (id: string, match: (step: z.infer<typeof Step>) => boolean) => steps(id).findIndex(match)
  const buildStep = (id: string) => indexOf(id, (step) => /bun run tauri build/.test(step.run ?? ""))

  it("builds the web UI once, exactly as the Tauri beforeBuildCommand does, and records its digest", () => {
    const ui = steps("linux-desktop-ui")
    const build = ui.find((step) => step.run === tauriConfig.build.beforeBuildCommand)
    expect(tauriConfig.build.frontendDist).toBe("../dist")
    expect(build?.["working-directory"]).toBe("packages/desktop")
    const digest = ui.find((step) => step.id === "digest")
    expect(digest?.run).toContain('digest="$(sh packaging/linux/desktop-ui-digest.sh packages/desktop/dist)"')
    expect(job("linux-desktop-ui").outputs?.ui_sha256).toBe("${{ steps.digest.outputs.ui_sha256 }}")
    const keep = ui.find((step) => step.uses?.startsWith("actions/upload-artifact@"))
    expect(keep?.with).toEqual({
      name: UI_ARTIFACT,
      path: "packages/desktop/dist",
      "if-no-files-found": "error",
      "retention-days": 1,
    })
    expect(ui.indexOf(build ?? ui[0])).toBeLessThan(ui.indexOf(digest ?? ui[0]))
    expect(runs("linux-desktop-ui")).toContain('echo "ELLMGATE_VERSION=$VERSION" >> "$GITHUB_ENV"')
  })

  it("gives the Debian and Ubuntu Desktop the web UI, checked against that digest before tauri build", () => {
    for (const id of ["linux-desktop"]) {
      expect({ id, needs: needs(id) }).toEqual({ id, needs: ["linux-desktop-ui"] })
      const collect = indexOf(id, (step) => step.uses?.startsWith("actions/download-artifact@") === true)
      const check = indexOf(id, (step) => step.name === "Check the Desktop web UI is the one linux-desktop-ui built")
      expect(steps(id)[collect]?.with).toEqual({ name: UI_ARTIFACT, path: "packages/desktop/dist" })
      expect(steps(id)[check]?.env).toEqual({ DESKTOP_UI_SHA256: UI_DIGEST })
      expect(steps(id)[check]?.run).toBe(
        'sh packaging/linux/desktop-ui-digest.sh packages/desktop/dist "$DESKTOP_UI_SHA256"',
      )
      expect({ id, order: collect >= 0 && collect < check && check < buildStep(id) }).toEqual({ id, order: true })
      expect(runs(id)).not.toMatch(/bun run build\b|vite build/)
    }
  })

  it("turns the Tauri beforeBuildCommand off only behind a checked web UI", () => {
    const debian = steps("linux-desktop")[buildStep("linux-desktop")]
    expect(debian?.run).toContain(SKIP_HOOK)
    const hookOff = Object.keys(workflow.jobs).filter((id) => runs(id).includes("beforeBuildCommand"))
    expect(hookOff).toEqual(["linux-desktop"])
  })

  it("keeps the Tauri beforeBuildCommand on Windows and macOS, which build the web UI themselves", () => {
    expect(runs("macos-build")).toContain("bun run tauri build --ci --config src-tauri/tauri.prod.conf.json")
    expect(runs("installers")).toContain("bun packaging/tools/build-msi.ts")
    expect(tauriBuildArgs("overlay.json", "x86_64-pc-windows-msvc").join(" ")).not.toContain("beforeBuildCommand")
    const prod = readFileSync(path.join(REPO_ROOT, "packages/desktop/src-tauri/tauri.prod.conf.json"), "utf8")
    expect(prod).not.toContain("beforeBuildCommand")
    expect(prod).not.toContain("frontendDist")
  })

  it("never puts --cwd before run in any workflow, which Bun answers with its usage and exit code 0", () => {
    const workflows = path.join(REPO_ROOT, ".github/workflows")
    const offenders = readdirSync(workflows)
      .filter((name) => /\.ya?ml$/.test(name))
      .filter((name) => /bun\s+--cwd[\s=]\S+\s+run\b/.test(readFileSync(path.join(workflows, name), "utf8")))
    expect(offenders).toEqual([])
  })
})

describe("Desktop web UI digest", () => {
  const script = path.join(REPO_ROOT, "packaging/linux/desktop-ui-digest.sh")

  async function digest(dir: string, expected?: string): Promise<{ code: number; out: string }> {
    const child = Bun.spawn(["sh", script, dir, ...(expected === undefined ? [] : [expected])], {
      stdout: "pipe",
      stderr: "ignore",
    })
    const out = (await new Response(child.stdout).text()).trim()
    return { code: await child.exited, out }
  }

  async function withDist(run: (dist: string) => Promise<void>): Promise<void> {
    const scratch = createScratchDirSync("ellmgate-desktop-ui-")
    const dist = path.join(scratch.path, "dist")
    try {
      mkdirSync(path.join(dist, "assets"), { recursive: true })
      writeFileSync(path.join(dist, "index.html"), "<!doctype html>")
      writeFileSync(path.join(dist, "assets", "index-abc.js"), "export {}")
      await run(dist)
    } finally {
      removeScratchDirSync(scratch)
    }
  }

  it("prints a SHA-256 and accepts the same tree", async () => {
    await withDist(async (dist) => {
      const first = await digest(dist)
      expect(first.code).toBe(0)
      expect(first.out).toMatch(/^[0-9a-f]{64}$/)
      expect((await digest(dist, first.out)).code).toBe(0)
    })
  })

  it("rejects a changed or added file, a missing index.html and an expected value that is not a SHA-256", async () => {
    await withDist(async (dist) => {
      const recorded = (await digest(dist)).out
      writeFileSync(path.join(dist, "assets", "extra.js"), "")
      expect((await digest(dist, recorded)).code).toBe(1)
      expect((await digest(dist, "abc")).code).toBe(1)
    })
    await withDist(async (dist) => {
      const recorded = (await digest(dist)).out
      writeFileSync(path.join(dist, "assets", "index-abc.js"), "export const changed = 1")
      expect((await digest(dist, recorded)).code).toBe(1)
    })
    await withDist(async (dist) => {
      const recorded = (await digest(dist)).out
      expect((await digest(path.join(dist, "assets"), recorded)).code).toBe(1)
      expect((await digest(path.join(dist, "missing"))).code).toBe(1)
    })
  })

  it("refuses the wrong number of arguments", async () => {
    const child = Bun.spawn(["sh", script], { stdout: "ignore", stderr: "ignore" })
    expect(await child.exited).toBe(2)
  })
})

describe("release asset check", () => {
  const script = path.join(REPO_ROOT, "packaging/linux/check-release-assets.sh")
  const complete = ["ellmgate_1.0.0_amd64.deb", "ellmgate-desktop_1.0.0_amd64.deb", "ellmgate-1.0.0.x86_64.rpm"]

  async function check(files: readonly string[]): Promise<number> {
    const scratch = createScratchDirSync("ellmgate-release-assets-")
    const dir = path.join(scratch.path, "assets")
    try {
      mkdirSync(dir)
      for (const file of files) writeFileSync(path.join(dir, file), "")
      const child = Bun.spawn(["sh", script, dir], { stdout: "ignore", stderr: "ignore" })
      return await child.exited
    } finally {
      removeScratchDirSync(scratch)
    }
  }

  it("passes the base deb and rpm and the Desktop deb, with their checksums and SBOMs beside them", async () => {
    expect(await check(complete)).toBe(0)
    expect(
      await check([...complete, ...complete.map((file) => `${file}.sha256`), "ellmgate-1.0.0.x86_64.rpm.cdx.json"]),
    ).toBe(0)
  })

  it("fails when a package is missing or doubled", async () => {
    for (const missing of complete) expect(await check(complete.filter((file) => file !== missing))).toBe(1)
    expect(await check([...complete, "ellmgate-1.0.1.x86_64.rpm"])).toBe(1)
  })

  it("fails on any ellmgate-desktop rpm, generic or per EL release", async () => {
    for (const rpm of [
      "ellmgate-desktop-1.0.0.x86_64.rpm",
      "ellmgate-desktop-1.0.0.el8.x86_64.rpm",
      "ellmgate-desktop-1.0.0.el9.x86_64.rpm",
      "ellmgate-desktop-1.0.0.el10.x86_64.rpm",
    ]) {
      expect({ rpm, code: await check([...complete, rpm]) }).toEqual({ rpm, code: 1 })
    }
  })

  it("fails on any WebView runtime file or source rpm", async () => {
    for (const file of [
      "ellmgate-webview-runtime-2.54.3-3.el8.x86_64.rpm",
      "ellmgate-webview-runtime-2.54.3-3.el9.src.rpm",
      "ellmgate-webview-runtime-el8-x64.cdx.json",
      "ellmgate-1.0.0.src.rpm",
    ]) {
      expect({ file, code: await check([...complete, file]) }).toEqual({ file, code: 1 })
    }
  })
})

describe("package smoke test script", () => {
  const smoke = path.join(REPO_ROOT, "packaging/linux/smoke-test.sh")
  const source = readFileSync(smoke, "utf8")

  it("has no --launch or --runtime option any more", async () => {
    for (const flag of [["--launch"], ["--runtime", "/runtime"], ["--desktop", "--launch"]]) {
      const child = Bun.spawn(["sh", smoke, ...flag, "/a", "1", "/b", "1"], { stdout: "ignore", stderr: "ignore" })
      expect(await child.exited).toBe(2)
    }
    expect(source).not.toMatch(
      /\bRUNTIME_DIR|WEBVIEW_PREFIX|WEBVIEW_HELPERS|ellmgate-webview-runtime|immodules|wlheadless-run/,
    )
  })

  it("refuses --desktop on rpm systems, because there is no ellmgate-desktop rpm", () => {
    expect(source).toContain(
      '[ "$DESKTOP" = no ] || [ "$FORMAT" = deb ] || fail "--desktop is for Debian and Ubuntu only: there is no ellmgate-desktop rpm"',
    )
  })

  it("verifies the installed ellmgate rpm with rpm -V after the base install and after the single-package upgrade", () => {
    expect(source).toContain("changed=$(rpm -V ellmgate 2>&1 || true)")
    expect(source).toMatch(
      /expect_linked \/usr\/bin\/ellmgate-engine [^\n]*\nexpect_verified\npass "installed \$OLD_BASE"/,
    )
    const headless = source.slice(source.indexOf("upgrade_legacy_to_headless() {"))
    expect(headless).toContain('install_files "$NEW_BASE"\n')
    expect(headless).toContain("is left after upgrading the single package to the headless ellmgate rpm")
    expect(headless).toContain("expect_verified")
  })

  it("refuses --from-previous without exactly a previous folder, a new folder and a version", async () => {
    for (const args of [
      ["/previous", "/b"],
      ["/previous", "/b", "1", "extra"],
    ]) {
      const child = Bun.spawn(["sh", smoke, "--from-previous", ...args], { stdout: "ignore", stderr: "ignore" })
      expect(await child.exited).toBe(2)
    }
  })

  it("upgrades the previous split debs with apt after unpacking the new Desktop first and checks the enrolment record", () => {
    const upgrade = source.slice(source.indexOf("upgrade_from_previous() {"))
    expect(upgrade).toContain('dpkg --auto-deconfigure --unpack "$NEW_DESKTOP"')
    expect(upgrade).toContain('installed ellmgate || fail "unpacking ellmgate-desktop')
    expect(upgrade).toContain('dpkg --compare-versions "$old_version" ge "$bound"')
    expect(upgrade).toContain('dpkg --compare-versions 0.0.1-1 lt "$bound"')
    expect(upgrade).toContain('install_files "$NEW_BASE" "$NEW_DESKTOP"')
    expect(upgrade).toContain('expect_enrolment_record "the apt upgrade" "$record"')
    expect(upgrade.indexOf("--auto-deconfigure")).toBeLessThan(upgrade.indexOf('install_files "$NEW_BASE"'))
  })

  it("gives each test engine's account its keyring folder before gnome-keyring unlocks it", () => {
    const start = source.slice(source.indexOf("start_engine() {"), source.indexOf("owner_of() {"))
    const prepare = start.indexOf('prepare_keyring_folder "$engine_home" "$engine_user" "$@"\n')
    expect(prepare).toBeGreaterThan(start.indexOf("set -- setpriv --reuid"))
    expect(prepare).toBeLessThan(start.indexOf("gnome-keyring-daemon --unlock --components=secrets"))
    expect(start).toContain('gnome-keyring-daemon --unlock --components=secrets >"$2" 2>&1')
    expect(start).toContain('exec "$1" serve --socket "$3" >"$4"')
    expect(start).toContain('"$engine_bin" "$engine_logs/keyring.log" "$engine_socket" "$engine_logs/engine.stdout" </dev/null')
    expect(start).toContain('grep -Fxq "ellmgate engine listening on unix:$engine_socket" "$engine_logs/engine.stdout"')
    expect(start).toContain('cat "$engine_logs/keyring.log" "$engine_logs/engine.stdout" "$engine_logs/engine.log" >&2')
  })

  it.skipIf(process.platform === "win32")(
    "creates the keyring folder as the account, keeps folders that exist and refuses one another account owns",
    async () => {
      const helpers = ["fail() {", "prepare_keyring_folder() {"]
        .map((head) => {
          const begin = source.indexOf(head)
          return source.slice(begin, source.indexOf("\n}\n", begin) + 3)
        })
        .join("")
      const scratch = createScratchDirSync("ellmgate-keyring-folder-")
      const home = path.join(scratch.path, "home")
      const run = async (user: string) => {
        const child = Bun.spawn(["sh", "-c", `${helpers}prepare_keyring_folder "$1" "$2"`, "sh", home, user], {
          stdout: "ignore",
          stderr: "pipe",
        })
        return { code: await child.exited, stderr: await new Response(child.stderr).text() }
      }
      try {
        mkdirSync(home)
        const owner = (await Bun.$`id -un`.text()).trim()
        expect(await run(owner)).toEqual({ code: 0, stderr: "" })
        for (const part of [".local", ".local/share", ".local/share/keyrings"]) {
          expect(statSync(path.join(home, part)).mode & 0o777).toBe(0o700)
        }
        chmodSync(path.join(home, ".local"), 0o755)
        expect(await run(owner)).toEqual({ code: 0, stderr: "" })
        expect(statSync(path.join(home, ".local")).mode & 0o777).toBe(0o755)
        const refused = await run("ellmgate-not-the-owner")
        expect(refused.code).toBe(1)
        expect(refused.stderr).toContain("does not belong to ellmgate-not-the-owner")
      } finally {
        removeScratchDirSync(scratch)
      }
    },
  )

  it("launches headless under Xvfb and checks the system web process and the mapped libraries", () => {
    expect(source).toContain("xvfb-run -a")
    expect(source).toContain("candidate=/usr/lib/x86_64-linux-gnu/webkit2gtk-4.1/WebKitWebProcess")
    expect(source).toContain("grep -q 'libsoup-2\\.4' \"/proc/$pid/maps\"")
  })

  it("launches the Desktop as an unprivileged user with the WebKit sandbox on and proves the web process runs in bubblewrap", () => {
    expect(source).not.toContain("WEBKIT_DISABLE_SANDBOX_THIS_IS_DANGEROUS=1")
    expect(source).toContain('setpriv --reuid "$(id -u "$LAUNCH_USER")"')
    expect(source).toContain("bwrap=/usr/bin/bwrap")
    expect(source).toContain("/^NSpid:/ { print NF - 1 }")
    expect(source).toContain("for namespace in mnt user; do")
    expect(source).toContain("stands between the Desktop and WebKitWebProcess")
    expect(source).toContain('sandboxed=$(expect_sandboxed "$web" "$desktop" "$bwrap" 2>&1)')
    expect(source).toContain("-perm /6000 -path '*ellmgate*'")
  })

  it("starts the Desktop with only the launch user's login environment, so no path of the calling account reaches WebKit's bubblewrap binds", () => {
    const launch = source.slice(source.indexOf("start_desktop() {"), source.indexOf("expect_desktop_launches() {"))
    expect(launch).toContain('cd "$home"')
    expect(launch).toContain('exec env -i HOME="$home" USER="$LAUNCH_USER" LOGNAME="$LAUNCH_USER"')
    expect(launch).toContain('XDG_RUNTIME_DIR="$runtime_dir"')
    expect(launch).toContain("PATH=/usr/local/bin:/usr/bin:/bin")
    expect(launch).not.toMatch(/XDG_(CONFIG|DATA|CACHE|STATE)_HOME|WEBKIT_|PULSE_|DBUS_SESSION_BUS_ADDRESS/)
    expect(launch.indexOf("env -i")).toBeLessThan(launch.indexOf("setpriv --reuid"))
  })

  it("checks the AppArmor profile on the Debian family: installed and parsed on AppArmor 4, absent before it, gone after removal", () => {
    expect(source).toContain("apt-get install -y --no-install-recommends apparmor")
    expect(source).toContain("APPARMOR_PROFILE=/etc/apparmor.d/ellmgate")
    expect(source).toContain("if [ ! -f /etc/apparmor.d/abi/4.0 ]; then")
    expect(source).toContain('apparmor_parser --skip-kernel-load --skip-cache --quiet "$APPARMOR_PROFILE"')
    expect(source).toContain('cmp -s /usr/lib/ellmgate/ellmgate.apparmor "$APPARMOR_PROFILE"')
    expect(source).toContain('for path in $BASE_FILES $DESKTOP_FILES /usr/lib/ellmgate "$APPARMOR_PROFILE"; do')
    expect(source).toMatch(/expect_headless\nexpect_apparmor_profile\n/)
  })
})

describe("Linux install tests", () => {
  const matrix = z.array(MatrixEntry).parse(job("linux-install-test").strategy?.matrix.include)

  it("cover Debian 12, Ubuntu 22.04 and 24.04 and AlmaLinux 8, 9 and 10", () => {
    expect(matrix.map((entry) => entry.distro)).toEqual([
      "debian-12",
      "ubuntu-22.04",
      "ubuntu-24.04",
      "almalinux-8",
      "almalinux-9",
      "almalinux-10",
    ])
  })

  it("pin every image by digest", () => {
    for (const entry of matrix) expect(entry.image).toMatch(DIGEST)
  })

  it("install the Desktop deb on Debian and Ubuntu and only the headless ellmgate rpm on AlmaLinux", () => {
    expect(matrix.map((entry) => [entry.distro, entry.desktop])).toEqual([
      ["debian-12", true],
      ["ubuntu-22.04", true],
      ["ubuntu-24.04", true],
      ["almalinux-8", false],
      ["almalinux-9", false],
      ["almalinux-10", false],
    ])
    const collect = steps("linux-install-test").find((step) => step.name === "Collect ellmgate-desktop")
    expect(collect?.if).toBe("matrix.desktop")
    expect(collect?.with?.name).toBe("ellmgate-packages-linux-x64-desktop-deb-${{ github.sha }}")
  })

  it("need neither EPEL nor a WebView runtime nor a launch on any AlmaLinux release", () => {
    const install = JSON.stringify(job("linux-install-test"))
    expect(install).not.toMatch(/epel|EPEL|runtime|RUNTIME|launch|LAUNCH|crb/)
    expect(runs("linux-install-test")).not.toContain("apparmor_restrict_unprivileged_userns")
    expect(runs("linux-install-test")).not.toContain("unconfined")
  })

  it("use apt on the Debian family and dnf on the RHEL family", () => {
    for (const entry of matrix) expect(entry.format).toBe(entry.distro.startsWith("almalinux") ? "rpm" : "deb")
  })

  it("upgrade the earlier single ellmgate package in place on one deb and one rpm distribution", () => {
    expect(matrix.filter((entry) => entry.legacy).map((entry) => entry.distro)).toEqual(["debian-12", "almalinux-10"])
    expect(runs("linux-install-test")).toContain('sh /smoke/smoke-test.sh --from-legacy "$LEGACY" /packages')
  })

  it("upgrade the split debs by one version on every Debian and Ubuntu release", () => {
    const upgrade = steps("linux-install-test").filter((step) => step.if === "matrix.format == 'deb'")
    expect(upgrade.map((step) => step.uses?.split("@")[0] ?? "run")).toEqual(["actions/download-artifact", "run"])
    expect(upgrade[0]?.with?.name).toBe("linux-previous-split-x64")
    expect(upgrade[1]?.run).toContain('sh /smoke/smoke-test.sh --from-previous /previous /packages "$VERSION"')
    expect(upgrade[1]?.run).toContain('--volume "$RUNNER_TEMP/previous:/previous:ro"')
  })

  it("run the package smoke test in the container with the flags the matrix asks for", () => {
    const script = runs("linux-install-test")
    expect(script).toContain('"$IMAGE"')
    expect(script).toContain('if [ "$DESKTOP" = true ]; then set -- --desktop; fi')
    expect(script).toContain('sh /smoke/smoke-test.sh "$@" /packages "$VERSION" /packages "$VERSION"')
    expect(script).not.toContain("--privileged")
    expect(script).not.toContain("SYS_ADMIN")
  })
})

describe("AppArmor host test", () => {
  const smoke = path.join(REPO_ROOT, "packaging/linux/smoke-test.sh")
  const source = readFileSync(smoke, "utf8")
  const hostTest = source.slice(source.indexOf("apparmor_host_test() {"))

  it("runs on the Ubuntu 24.04 runner itself after the packages are built and gates the release", () => {
    expect(job("linux-apparmor-test")["runs-on"]).toBe("ubuntu-24.04")
    expect(needs("linux-apparmor-test")).toEqual(["linux-packages"])
    expect(needs("supply-chain")).toContain("linux-apparmor-test")
    expect(job("supply-chain").if).toContain("needs.linux-apparmor-test.result == 'success'")
  })

  it("installs the released base and Desktop debs from the same artifacts as the install tests", () => {
    const collected = steps("linux-apparmor-test")
      .filter((step) => step.uses?.startsWith("actions/download-artifact@"))
      .map((step) => [String(step.with?.name), String(step.with?.path)])
    expect(collected).toEqual([
      ["ellmgate-packages-linux-x64-base-deb-${{ github.sha }}", "${{ runner.temp }}/packages"],
      ["ellmgate-packages-linux-x64-desktop-deb-${{ github.sha }}", "${{ runner.temp }}/packages"],
    ])
  })

  it("keeps the user namespace restriction on and runs the smoke test on the host, never in a container", () => {
    const script = runs("linux-apparmor-test")
    expect(script).toContain("sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=1")
    expect(script).not.toContain("apparmor_restrict_unprivileged_userns=0")
    expect(script).toContain('sudo sh packaging/linux/smoke-test.sh --apparmor-host "$RUNNER_TEMP/packages" "$VERSION"')
    expect(script).not.toContain("docker")
    expect(script).not.toContain("unconfined")
  })

  it("refuses --apparmor-host without exactly a package folder and a version", async () => {
    for (const args of [["/packages"], ["/packages", "1", "extra"]]) {
      const child = Bun.spawn(["sh", smoke, "--apparmor-host", ...args], { stdout: "ignore", stderr: "ignore" })
      expect(await child.exited).toBe(2)
    }
  })

  it("requires the restriction, the loaded profiles and the engine attached to its profile", () => {
    expect(source).toContain("USERNS_RESTRICTION=/proc/sys/kernel/apparmor_restrict_unprivileged_userns")
    expect(source).toContain("APPARMOR_LOADED=/sys/kernel/security/apparmor/profiles")
    expect(source).toContain("aa-status >/tmp/aa-status.log 2>&1")
    expect(source).toContain('grep -qx "$profile (unconfined)" "$APPARMOR_LOADED"')
    expect(source).toContain('[ "$label" = "ellmgate-engine (unconfined)" ]')
    expect(source).toContain('[ "$label" = unconfined ] || fail "a copy of the engine outside /usr/bin')
    expect(source).toContain('[ "$label" = "ellmgate (unconfined)" ]')
  })

  it("runs the engine's strict bubblewrap sandbox as an unprivileged user under the engine profile, and refuses it outside", () => {
    const engineFlags = ["--die-with-parent", "--new-session", "--unshare-pid", "--unshare-uts", "--unshare-ipc"]
    const engineBwrap = readFileSync(
      path.join(REPO_ROOT, "packages/ellmgate-engine/crates/ellmgate-engine/src/sandbox/linux.rs"),
      "utf8",
    )
    for (const flag of [...engineFlags, "--unshare-cgroup-try"]) expect(engineBwrap).toContain(`"${flag}",`)
    expect(source).toContain([...engineFlags, "--unshare-cgroup-try"].join(" "))
    expect(source).toContain("--tmpfs /tmp --unshare-net")
    expect(source).toContain("engine_sandbox aa-exec -p ellmgate-engine --")
    expect(source).toContain('[ "$inner" != "$outer" ] || fail')
    expect(source).toContain(
      'if engine_sandbox >/tmp/engine-sandbox-control.log 2>&1 || [ -e "$ENGINE_SANDBOX_DIR/ran-in-sandbox" ]; then',
    )
    expect(source).toContain("as_launch_user unshare --user --map-root-user /bin/true")
  })

  it("checks in order and removes the packages and the profile afterwards", () => {
    const order = [
      "expect_userns_restricted",
      'install_files "$NEW_BASE" "$NEW_DESKTOP"',
      "expect_apparmor_profile",
      "expect_profiles_loaded",
      "expect_engine_attached",
      "expect_engine_sandbox",
      "expect_unrelated_userns_refused",
      "expect_desktop_launches",
      "remove_packages ellmgate",
    ].map((call) => hostTest.indexOf(call))
    expect(order.every((position) => position > 0)).toBe(true)
    expect([...order].sort((left, right) => left - right)).toEqual(order)
    expect(hostTest).toContain("removing ellmgate left the $profile profile loaded")
  })
})
