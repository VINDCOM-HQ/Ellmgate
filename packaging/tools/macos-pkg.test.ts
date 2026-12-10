import { afterEach, describe, expect, it } from "bun:test"
import { chmodSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs"
import path from "node:path"
import { REPO_ROOT } from "@ellmgate-ai/script"
import { z } from "zod"
import {
  createScratchDirSync,
  removeScratchDirSync,
  type ScratchDir,
} from "../../packages/platform-core/src/testing/scratch-dir"
import { attributeOf, firstTag, startTag } from "./markup"

const MACOS = path.join(REPO_ROOT, "packaging/macos")
const read = (relative: string) => readFileSync(path.join(MACOS, relative), "utf8")
const SCRIPTS = [
  "build-pkg.sh",
  "release-signing.sh",
  "scripts/preinstall",
  "scripts/postinstall",
  "stop-engines.sh",
  "machine-services.sh",
  "build-machine-services.sh",
] as const
const DISTRIBUTION = read("distribution.xml")
const BACKGROUNDS = ["background", "background-darkAqua"] as const
const BACKGROUND_SIZE = { width: 620, height: 418 } as const

function pngSize(file: string): { readonly width: number; readonly height: number; readonly alpha: boolean } {
  const bytes = readFileSync(path.join(MACOS, file))
  expect(bytes.subarray(1, 4).toString("ascii")).toBe("PNG")
  const colourType = bytes.readUInt8(25)
  const transparency = bytes.includes(Buffer.from("tRNS", "ascii"))
  return {
    width: bytes.readUInt32BE(16),
    height: bytes.readUInt32BE(20),
    alpha: colourType === 4 || colourType === 6 || transparency,
  }
}

function attribute(element: string, name: string): string | undefined {
  return attributeOf(firstTag(DISTRIBUTION, element), name)
}

async function parses(source: string): Promise<boolean> {
  const child = Bun.spawn(["sh", "-n"], { stdin: new TextEncoder().encode(source), stderr: "pipe" })
  return (await child.exited) === 0
}

describe("macOS pkg build", () => {
  const build = read("build-pkg.sh")

  it("installs the app into /Applications and the command-line binaries into the machine bin folder", () => {
    expect(build).toContain('BIN_LOCATION="/Library/Application Support/ellmgate/bin"')
    expect(build).toContain("--install-location /Applications")
    expect(build).toContain('--install-location "$BIN_LOCATION"')
    for (const name of [
      "ellmgate-engine",
      "ellmgate-tui",
      "ellmgate-netproxy",
      "ellmgate-keychain-helper",
      "ellmgate-logdir",
    ]) {
      expect(build).toContain(`"$STAGE/bin-root/${name}"`)
    }
  })

  it("ships the Desktop third-party notices beside the binaries", () => {
    expect(build).toContain('NOTICES="$SOURCE_DIRECTORY/../../packages/desktop/src-tauri/THIRD_PARTY_NOTICES.txt"')
    expect(build).toContain('install -m 0644 "$NOTICES" "$STAGE/bin-root/THIRD_PARTY_NOTICES.txt"')
  })

  it("keeps the app at its install location instead of following a moved copy", () => {
    expect(build).toContain("BundleIsRelocatable false")
  })

  it("runs the engine stop before any payload by attaching the scripts to the first package", () => {
    const engine = build.indexOf('--identifier "$ENGINE_IDENTIFIER"')
    expect(build.lastIndexOf('--scripts "$STAGE/scripts"', engine)).toBeGreaterThan(-1)
    const outline = DISTRIBUTION.slice(
      DISTRIBUTION.indexOf("<choices-outline>"),
      DISTRIBUTION.indexOf("</choices-outline>"),
    )
    expect(outline.indexOf('choice="ai.vindcom.ellmgate.engine"')).toBeGreaterThan(-1)
    expect(outline.indexOf('choice="ai.vindcom.ellmgate.engine"')).toBeLessThan(
      outline.indexOf('choice="ai.vindcom.ellmgate.app"'),
    )
  })

  it("ships no engine config schema and builds an unsigned pkg without any signing identity", () => {
    expect(build).not.toContain("schema")
    expect(build).not.toContain("--sign")
    expect(build).not.toContain("codesign")
    expect(build).not.toContain("security ")
  })

  it("stops engines by executable path, then checks the machine folders", () => {
    const preinstall = read("scripts/preinstall")
    expect(preinstall).toContain('. "$SCRIPTS_DIRECTORY/stop-engines.sh"')
    expect(preinstall).toContain('stop_ellmgate_engines "$DIRECTORY/bin/ellmgate-engine"')
    expect(preinstall.indexOf("stop_ellmgate_engines")).toBeLessThan(preinstall.indexOf("prepare"))
    expect(read("stop-engines.sh")).toContain("ps -axo pid=,comm=")
  })

  it("writes the enrolment policy and redeems a token after the binaries are in place", () => {
    const postinstall = read("scripts/postinstall")
    expect(postinstall).toContain('CLI="$DIRECTORY/bin/ellmgate-engine"')
    expect(postinstall.indexOf(" install ")).toBeLessThan(postinstall.indexOf(" redeem "))
    expect(postinstall).not.toContain("ELLMGATE_CLI")
  })

  it("creates the machine log folder root:wheel and writable only by root, before the token redeem", () => {
    const postinstall = read("scripts/postinstall")
    expect(postinstall).toContain('LOGS="${TARGET_VOLUME%/}/Library/Logs/Ellmgate"')
    const call = '/bin/sh "$SCRIPTS_DIRECTORY/ellmgate-log-folder.sh" "$LOGS" 0 0'
    expect(postinstall).toContain(call)
    expect(postinstall).not.toContain("install -d")
    expect(postinstall.match(/chmod [0-7]+/g)).toEqual(["chmod 4755"])
    expect(postinstall.indexOf(call)).toBeLessThan(postinstall.indexOf(" redeem "))
    expect(read("build-pkg.sh")).toContain(
      'install -m 0755 "$COMMON_DIRECTORY/ellmgate-log-folder.sh" "$STAGE/scripts/ellmgate-log-folder.sh"',
    )
    expect(read("scripts/preinstall")).not.toContain("Library/Logs")
  })

  it("installs the log folder helper and makes it set-user-ID root:wheel after the payload is in place", () => {
    const postinstall = read("scripts/postinstall")
    expect(build).toContain('install -m 0755 "$LOGDIR_HELPER" "$STAGE/bin-root/ellmgate-logdir"')
    expect(build).not.toMatch(/install -m [0-7]*[4-7][0-7]{3} /)
    expect(postinstall).toContain('LOGDIR_HELPER="$DIRECTORY/bin/ellmgate-logdir"')
    expect(postinstall).toContain('if [ ! -f "$LOGDIR_HELPER" ] || [ -L "$LOGDIR_HELPER" ]; then')
    expect(postinstall).toContain('chown root:wheel "$LOGDIR_HELPER"')
    expect(postinstall).toContain('chmod 4755 "$LOGDIR_HELPER"')
    expect(postinstall.indexOf("chown root:wheel")).toBeLessThan(postinstall.indexOf("chmod 4755"))
    expect(read("scripts/preinstall")).toContain('/bin/sh "$HELPER" prepare "$DIRECTORY/bin" wheel')
  })

  it("has executable scripts that the shell parses", async () => {
    for (const script of SCRIPTS) {
      expect(await parses(read(script))).toBe(true)
    }
    if (process.platform !== "win32") {
      for (const script of ["build-pkg.sh", "release-signing.sh", "scripts/preinstall", "scripts/postinstall"]) {
        expect(statSync(path.join(MACOS, script)).mode & 0o111).not.toBe(0)
      }
    }
  })
})

describe("macOS machine services", () => {
  const build = read("build-pkg.sh")
  const services = read("machine-services.sh")
  const preinstall = read("scripts/preinstall")
  const postinstall = read("scripts/postinstall")

  it("installs each daemon's binary beside the other binaries and its property list in a launchd folder", () => {
    expect(build).toContain("--machine-services-dir) MACHINE_SERVICES=$2 ;;")
    expect(build).toContain('install -m 0755 "$service_binary" "$STAGE/bin-root/ellmgate-$name"')
    expect(build).toContain('install -m 0644 "$daemon" "$STAGE/bin-root/launchd/$label.plist"')
    expect(build).toContain('plutil -lint "$daemon"')
    expect(build).toContain("SERVICE_NAME_PATTERN='^[a-z0-9]+(-[a-z0-9]+)*$'")
    expect(build).toContain('install -m 0644 "$SOURCE_DIRECTORY/machine-services.sh" "$STAGE/scripts/machine-services.sh"')
  })

  it("stops the Ellmgate daemons before any file is replaced", () => {
    expect(preinstall).toContain('. "$SCRIPTS_DIRECTORY/machine-services.sh"')
    expect(preinstall.indexOf("stop_ellmgate_machine_services")).toBeLessThan(preinstall.indexOf("stop_ellmgate_engines "))
  })

  it("starts the daemons last, after the policy is written and the machine enrolled", () => {
    expect(postinstall).toContain('DAEMONS="$DIRECTORY/bin/launchd"')
    const start = postinstall.indexOf('start_ellmgate_machine_services "$DAEMONS"')
    expect(start).toBeGreaterThan(postinstall.indexOf(" redeem "))
    expect(start).toBeGreaterThan(postinstall.indexOf("chmod 4755"))
  })

  it("manages only Ellmgate daemons, installed root:wheel and restarted through launchctl", () => {
    expect(services).toContain("ELLMGATE_DAEMON_PREFIX=ai.vindcom.ellmgate.")
    expect(services).toContain("ELLMGATE_LAUNCH_DAEMONS=/Library/LaunchDaemons")
    expect(services).toContain('install -m 0644 -o root -g wheel "$ellmgate_plist" "$ellmgate_daemon"')
    expect(services).toContain('launchctl bootstrap system "$ellmgate_daemon"')
    expect(services).toContain('launchctl bootout "system/$ellmgate_label"')
    expect(services).not.toContain("device-agent")
  })

  it("does nothing when the pkg carries no daemon", async () => {
    const script = `${services}\nlaunchctl() { echo "launchctl $*"; }\ninstall() { echo "install $*"; }\nELLMGATE_LAUNCH_DAEMONS=/nonexistent-ellmgate-daemons\nstart_ellmgate_machine_services /nonexistent-ellmgate-source\nstop_ellmgate_machine_services\n`
    const child = Bun.spawn(["sh", "-c", script], { stdout: "pipe", stderr: "pipe" })
    expect(await child.exited).toBe(0)
    expect(await new Response(child.stdout).text()).toBe("")
  })

  it("signs and verifies each daemon binary under its launchd label", () => {
    const signer = read("release-signing.sh")
    expect(signer).toContain('printf \'%s:%s\\n\' "ellmgate-${label#ai.vindcom.ellmgate.}" "$label"')
    expect(signer).toContain('sign_code --identifier "$identifier" -- "$binary"')
    expect(signer).toContain(
      'verify_machine_services "$WORK/expanded/engine.pkg/Payload" "$WORK/expanded/engine.pkg/Payload/launchd"',
    )
  })

  it("fails when the machine services folder it was given is missing, at build and at signing", () => {
    const signer = read("release-signing.sh")
    expect(build).toContain('if [ -n "$MACHINE_SERVICES" ]; then\n  if [ ! -d "$MACHINE_SERVICES" ] || [ -L "$MACHINE_SERVICES" ]; then')
    expect(build).not.toContain('[ -e "$MACHINE_SERVICES" ]')
    expect(signer).toContain('fail "--machine-services must be a folder"')
    expect(signer).not.toContain('[ -n "$MACHINE_SERVICES" ] && [ -d "$MACHINE_SERVICES" ]')
  })

  it("checks each daemon's label and program against its file name at build and at verification", () => {
    const signer = read("release-signing.sh")
    expect(build).toContain(`/usr/libexec/PlistBuddy -c 'Print :Label' "$daemon"`)
    expect(build).toContain(`/usr/libexec/PlistBuddy -c 'Print :ProgramArguments:0' "$daemon"`)
    expect(build).toContain('= "$BIN_LOCATION/ellmgate-$name" ]')
    expect(signer).toContain(`/usr/libexec/PlistBuddy -c 'Print :Label' "$1"`)
    expect(signer).toContain(`/usr/libexec/PlistBuddy -c 'Print :ProgramArguments:0' "$1"`)
    expect(signer).toContain('BIN_LOCATION="/Library/Application Support/ellmgate/bin"')
  })

  describe("edition check of the signed pkg", () => {
    let scratch: ScratchDir | undefined

    afterEach(() => {
      removeScratchDirSync(scratch)
      scratch = undefined
    })

    async function verifyEdition(edition: string, files: readonly string[]): Promise<{ code: number; out: string }> {
      scratch = createScratchDirSync("macos-edition")
      const payload = scratch.path
      mkdirSync(path.join(payload, "launchd"))
      const engine = path.join(payload, "ellmgate-engine")
      writeFileSync(engine, `#!/bin/sh\nprintf '%s\n' '${edition}'\n`)
      chmodSync(engine, 0o755)
      for (const file of files) writeFileSync(path.join(payload, file), "x")
      const signer = read("release-signing.sh")
      const functions = signer.slice(0, signer.indexOf('[ "$#" -ge 1 ] || usage'))
      const script = `${functions}\nverify_edition_services "$1" "$1/launchd"\n`
      const child = Bun.spawn(["sh", "-s", payload], {
        stdin: new TextEncoder().encode(script),
        stdout: "pipe",
        stderr: "pipe",
      })
      const code = await child.exited
      const out = (await new Response(child.stdout).text()) + (await new Response(child.stderr).text())
      return { code, out }
    }

    it("requires machine services, each with its program, in an Enterprise pkg", async () => {
      const complete = await verifyEdition("enterprise", [
        "ellmgate-example-service",
        "launchd/ai.vindcom.ellmgate.example-service.plist",
      ])
      expect(complete.code).toBe(0)
      expect(complete.out).toContain("verified the enterprise machine services")
      const missing = await verifyEdition("enterprise", [])
      expect(missing.code).toBe(1)
      expect(missing.out).toContain("the Enterprise pkg carries no machine services")
      const noProgram = await verifyEdition("enterprise", ["launchd/ai.vindcom.ellmgate.example-service.plist"])
      expect(noProgram.code).toBe(1)
      expect(noProgram.out).toContain("the Enterprise pkg has no ellmgate-example-service")
    })

    it("refuses machine services in a Community pkg and an unknown edition", async () => {
      expect((await verifyEdition("community", [])).code).toBe(0)
      const carried = await verifyEdition("community", ["launchd/ai.vindcom.ellmgate.example-service.plist"])
      expect(carried.code).toBe(1)
      expect(carried.out).toContain("the Community pkg must not carry machine services")
      expect((await verifyEdition("unknown", [])).code).toBe(1)
    })
  })

  it("builds the services in macos-build, packs them and passes them to signing and the pkg", () => {
    const workflow = readFileSync(path.join(REPO_ROOT, ".github/workflows/desktop.yml"), "utf8")
    expect(workflow).toContain(
      'sh packaging/macos/build-machine-services.sh "$MACOS_TARGETS" "$RUNNER_TEMP/machine-services"',
    )
    expect(workflow).toContain('ditto "$RUNNER_TEMP/machine-services" "$payload/machine-services"')
    expect(workflow).toContain('--machine-services "$RUNNER_TEMP/payload/machine-services"')
    expect(workflow).toContain('--machine-services-dir "$payload/machine-services"')
    expect(read("build-machine-services.sh")).toContain("/packaging/macos/build-machine-service.sh; do")
  })
})

describe("macOS pkg distribution", () => {
  const build = read("build-pkg.sh")

  it("builds the product archive from the distribution file with its resources and both component packages", () => {
    expect(build).toContain(
      'sed "s/@ELLMGATE_VERSION@/$VERSION/g" "$SOURCE_DIRECTORY/distribution.xml" >"$STAGE/distribution.xml"',
    )
    expect(build).toContain('productbuild --distribution "$STAGE/distribution.xml"')
    expect(build).toContain('--resources "$STAGE/resources"')
    expect(build).toContain('--package-path "$STAGE"')
    expect(build).not.toContain("productbuild --package")
    expect(build.indexOf('"$STAGE/app.pkg"')).toBeLessThan(build.indexOf("productbuild --distribution"))
    for (const id of ["ai.vindcom.ellmgate.engine", "ai.vindcom.ellmgate.app"]) {
      expect(DISTRIBUTION).toContain(startTag("pkg-ref", { id }, "/>"))
      expect(DISTRIBUTION).toContain(startTag("line", { choice: id }, "/>"))
    }
    expect(DISTRIBUTION).toContain(
      '<pkg-ref id="ai.vindcom.ellmgate.engine" version="@ELLMGATE_VERSION@" onConclusion="none">engine.pkg</pkg-ref>',
    )
    expect(DISTRIBUTION).toContain(
      '<pkg-ref id="ai.vindcom.ellmgate.app" version="@ELLMGATE_VERSION@" onConclusion="none">app.pkg</pkg-ref>',
    )
  })

  it("installs only to the system volume, for both architectures, without a customise step", () => {
    expect(attribute("domains", "enable_localSystem")).toBe("true")
    expect(attribute("domains", "enable_anywhere")).toBe("false")
    expect(attribute("domains", "enable_currentUserHome")).toBe("false")
    expect(attribute("options", "hostArchitectures")).toBe("arm64,x86_64")
    expect(attribute("options", "customize")).toBe("never")
    expect(DISTRIBUTION).not.toContain("<script")
  })

  it("titles the installer Ellmgate and shows a plain welcome and the product licence", () => {
    expect(DISTRIBUTION).toContain("<title>Ellmgate</title>")
    expect(attribute("welcome", "file")).toBe("welcome.txt")
    expect(attribute("license", "file")).toBe("licence.txt")
    expect(build).toContain('LICENCE="$SOURCE_DIRECTORY/../../packages/desktop/src-tauri/installer/licence.txt"')
    expect(build).toContain('install -m 0644 "$LICENCE" "$STAGE/resources/licence.txt"')
    expect(build).toContain('install -m 0644 "$RESOURCES/welcome.txt" "$STAGE/resources/welcome.txt"')
    const welcome = read("resources/welcome.txt")
    expect(welcome).toMatch(/^[\x20-\x7E\n]+$/)
    expect(welcome).toContain("VINDCOM")
    expect(welcome).toContain("https://docs.ellmgate.ai")
    expect(welcome).toContain("support@vindcom.com.au")
    expect(welcome.trimEnd().split("\n").length).toBeLessThanOrEqual(10)
  })

  it("draws the brand background for light and dark appearance from HiDPI pairs", () => {
    expect(attribute("background", "file")).toBe("background.tiff")
    expect(attribute("background-darkAqua", "file")).toBe("background-darkAqua.tiff")
    for (const element of ["background", "background-darkAqua"]) {
      expect(attribute(element, "alignment")).toBe("bottomleft")
      expect(attribute(element, "scaling")).toBe("none")
      expect(attribute(element, "mime-type")).toBe("image/tiff")
    }
    expect(build).toContain(
      'tiffutil -cathidpicheck "$RESOURCES/$background.png" "$RESOURCES/$background@2x.png" -out "$STAGE/resources/$background.tiff"',
    )
    for (const name of BACKGROUNDS) {
      const standard = pngSize(`resources/${name}.png`)
      const retina = pngSize(`resources/${name}@2x.png`)
      expect(standard).toEqual({ ...BACKGROUND_SIZE, alpha: true })
      expect(retina).toEqual({ width: BACKGROUND_SIZE.width * 2, height: BACKGROUND_SIZE.height * 2, alpha: true })
    }
  })
})

const SigningStep = z.object({
  name: z.string(),
  id: z.string().optional(),
  if: z.string().optional(),
  uses: z.string().optional(),
  run: z.string().optional(),
  env: z.record(z.string(), z.string()).optional(),
  with: z.record(z.string(), z.unknown()).optional(),
})
const SigningJob = z.object({
  if: z.string().optional(),
  needs: z.union([z.string(), z.array(z.string())]).optional(),
  environment: z.string().optional(),
  permissions: z.record(z.string(), z.string()).optional(),
  env: z.record(z.string(), z.string()).optional(),
  outputs: z.record(z.string(), z.string()).optional(),
  steps: z.array(SigningStep),
})
const DesktopWorkflow = z.object({ jobs: z.record(z.string(), z.unknown()) })

const SIGNING_SECRETS = [
  "MACOS_APP_CERT_P12",
  "MACOS_APP_CERT_PASSWORD",
  "MACOS_INSTALLER_CERT_P12",
  "MACOS_INSTALLER_CERT_PASSWORD",
  "APPLE_NOTARY_KEY_P8",
  "APPLE_NOTARY_KEY_ID",
  "APPLE_NOTARY_ISSUER_ID",
] as const
const SIGNED = "steps.signing.outputs.enabled == 'true'"
const UNSIGNED = "steps.signing.outputs.enabled != 'true'"
const DESKTOP_TEXT = readFileSync(path.join(REPO_ROOT, ".github/workflows/desktop.yml"), "utf8")
const DESKTOP_JOBS = DesktopWorkflow.parse(Bun.YAML.parse(DESKTOP_TEXT)).jobs
const signingJob = (id: string) => SigningJob.parse(DESKTOP_JOBS[id])
const stepNamed = (id: string, name: string) => {
  const found = signingJob(id).steps.find((step) => step.name === name)
  if (!found) throw new Error(`${id} has no step named ${name}`)
  return found
}
const releaseTeam = () => {
  const rust = readFileSync(path.join(REPO_ROOT, "packages/keychain-helper/rust/src/trust.rs"), "utf8")
  return rust.match(/^pub const RELEASE_TEAM_ID: &str = "([A-Z0-9]{10})";$/m)?.[1]
}

describe("macOS release signing", () => {
  const build = read("build-pkg.sh")
  const signer = read("release-signing.sh")
  const pkg = signingJob("macos-pkg")
  const names = pkg.steps.map((step) => step.name)

  it("builds without signing secrets in the release environment and signs in the macos-signing environment", () => {
    const build = signingJob("macos-build")
    expect(build.environment).toBe("release")
    expect(build.permissions).toEqual({ contents: "read" })
    expect(build.if).toContain("github.repository != 'VINDCOM-HQ/ellmgate'")
    expect(JSON.stringify(build)).not.toContain("secrets.")
    expect(pkg.environment).toBe("macos-signing")
    expect(pkg.permissions).toEqual({ contents: "read" })
    expect([pkg.needs].flat()).toEqual(["macos-build"])
    expect(pkg.if).toContain("github.repository != 'VINDCOM-HQ/ellmgate'")
    expect(pkg.if).toContain("(github.ref == 'refs/heads/main' || startsWith(github.ref, 'refs/tags/desktop-v'))")
    expect(pkg.env).toEqual({ APPLE_TEAM_ID: "${{ vars.APPLE_TEAM_ID }}" })
    expect(DESKTOP_TEXT).toContain("needs: [installers, macos-pkg,")
  })

  it("signs only when every secret and the team variable are present, and otherwise builds unsigned with a notice", () => {
    const check = stepNamed("macos-pkg", "Check for the release signing identity")
    expect(check.id).toBe("signing")
    expect(check.if).toBeUndefined()
    for (const secret of SIGNING_SECRETS) {
      expect(check.env?.[`HAS_${secret}`]).toBe(`\${{ secrets.${secret} != '' }}`)
    }
    expect(check.env?.HAS_APPLE_TEAM_ID).toBe("${{ vars.APPLE_TEAM_ID != '' }}")
    expect(Object.keys(check.env ?? {})).toHaveLength(SIGNING_SECRETS.length + 1)
    expect(check.run).toContain('echo "enabled=true" >> "$GITHUB_OUTPUT"')
    expect(check.run).toContain('echo "enabled=false" >> "$GITHUB_OUTPUT"')
    expect(check.run).toContain(
      'echo "::notice title=macOS signing::macOS signing identity not configured; package is unsigned"',
    )
    expect(check.run).not.toContain("exit 1")
    expect(check.run).not.toContain("::error::")
  })

  it("builds the same pkg either way and keeps the unsigned one only when signing is off", () => {
    const build = stepNamed("macos-pkg", "Build the pkg")
    expect(build.if).toBeUndefined()
    expect(build.run).toContain("sh packaging/macos/build-pkg.sh")
    expect(build.run).toContain('"$VERSION" "$RUNNER_TEMP/unsigned/Ellmgate-$VERSION-macos.pkg"')
    expect(stepNamed("macos-pkg", "Keep the unsigned pkg").if).toBe(UNSIGNED)
    const keep = stepNamed("macos-pkg", "Keep the pkg")
    expect(keep.if).toBeUndefined()
    expect(keep.with?.name).toBe("ellmgate-packages-macOS-universal-${{ github.sha }}")
    for (const name of [
      "Import the signing certificates into a temporary keychain",
      "Sign every binary and the app inside out with the hardened runtime",
      "Sign the pkg with the Developer ID Installer identity",
      "Notarise the pkg",
      "Staple the notarisation ticket to the pkg",
      "Verify the signed pkg, the app and every binary in it",
    ]) {
      expect({ name, if: stepNamed("macos-pkg", name).if }).toEqual({ name, if: SIGNED })
    }
    const order = [
      "Import the signing certificates into a temporary keychain",
      "Sign every binary and the app inside out with the hardened runtime",
      "Build the pkg",
      "Sign the pkg with the Developer ID Installer identity",
      "Notarise the pkg",
      "Staple the notarisation ticket to the pkg",
      "Verify the signed pkg, the app and every binary in it",
      "Delete the temporary keychain and key files",
      "Keep the pkg",
    ].map((name) => names.indexOf(name))
    expect(order).toEqual([...order].sort((a, b) => a - b))
  })

  it("hands secret values only to the steps that use them, never inside a run script", () => {
    const withValues = pkg.steps
      .filter((step) => Object.values(step.env ?? {}).some((value) => /secrets\.\w+ }}/.test(value)))
      .map((step) => step.name)
    expect(withValues).toEqual(["Import the signing certificates into a temporary keychain", "Notarise the pkg"])
    expect(Object.keys(stepNamed("macos-pkg", "Notarise the pkg").env ?? {})).toEqual([
      "APPLE_NOTARY_KEY_P8",
      "APPLE_NOTARY_KEY_ID",
      "APPLE_NOTARY_ISSUER_ID",
    ])
    for (const step of pkg.steps) {
      expect({ name: step.name, inline: (step.run ?? "").includes("${{") }).toEqual({ name: step.name, inline: false })
    }
  })

  it("imports the certificates into a temporary keychain and refuses an identity outside the release team", () => {
    const run = stepNamed("macos-pkg", "Import the signing certificates into a temporary keychain").run ?? ""
    expect(run).toContain("umask 077")
    expect(run).toContain('password="$(openssl rand -hex 32)"')
    expect(run).toContain("printf '::%s::%s\\n' add-mask \"$password\"")
    expect(run).not.toContain("::add-mask::")
    expect(run).toContain('security create-keychain -p "$password" "$keychain"')
    expect(run).toContain('security unlock-keychain -p "$password" "$keychain"')
    expect(run).toContain("-T /usr/bin/codesign -T /usr/bin/productsign")
    expect(run).toContain(
      'security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$password" "$keychain"',
    )
    expect(run).toContain('security default-keychain -d user -s "$keychain"')
    expect(run).toContain('rm -f "$signing/application.p12" "$signing/installer.p12"')
    expect(run).toContain("packages/keychain-helper/rust/src/trust.rs")
    expect(run).toContain("packages/keychain-helper/main.swift")
    expect(run).toContain('"$APPLE_TEAM_ID" != "$compiled"')
    expect(run).toContain('"$APPLE_TEAM_ID" != "$helper"')
    expect(run).toContain('if [[ "$team" != "$APPLE_TEAM_ID" ]]; then')
    expect(run).not.toMatch(/echo "\$MACOS_|cat "\$signing/)
  })

  it("deletes the temporary keychain and key files whatever happened", () => {
    const cleanup = stepNamed("macos-pkg", "Delete the temporary keychain and key files")
    expect(cleanup.if).toBe("always()")
    expect(cleanup.run).toContain('security delete-keychain "$keychain"')
    expect(cleanup.run).toContain('rm -rf "$RUNNER_TEMP/signing"')
  })

  it("fails on a rejected notarisation, prints the notary log, staples and verifies", () => {
    const notarise = stepNamed("macos-pkg", "Notarise the pkg").run ?? ""
    expect(notarise).toContain('xcrun notarytool submit "$MACOS_PKG" "${credentials[@]}" --output-format json')
    expect(notarise).not.toContain("notarytool submit \"$MACOS_PKG\" \"${credentials[@]}\" --wait")
    expect(notarise).toContain('echo "Notary submission $submission"')
    expect(notarise).toContain('>> "$GITHUB_STEP_SUMMARY"')
    expect(notarise).toContain('xcrun notarytool wait "$submission" "${credentials[@]}" --timeout 2h')
    expect(notarise).toContain('xcrun notarytool info "$submission" "${credentials[@]}" --output-format json')
    expect(notarise).toContain('xcrun notarytool history "${credentials[@]}"')
    expect(notarise).toContain('xcrun notarytool log "$submission"')
    expect(notarise).toContain('cat "$signing/notary-log.json"')
    expect(notarise).toContain('if [[ "$status" != "Accepted" ]]; then')
    expect(notarise).toContain('rm -f "$key"')
    expect(stepNamed("macos-pkg", "Staple the notarisation ticket to the pkg").run).toBe(
      'xcrun stapler staple "$MACOS_PKG"',
    )
    expect(stepNamed("macos-pkg", "Verify the signed pkg, the app and every binary in it").run).toBe(
      'sh packaging/macos/release-signing.sh verify-pkg --team "$APPLE_TEAM_ID" "$MACOS_PKG"',
    )
    expect(stepNamed("macos-pkg", "Sign the pkg with the Developer ID Installer identity").run).toContain(
      'productsign --sign "$MACOS_INSTALLER_IDENTITY" --keychain "$MACOS_SIGNING_KEYCHAIN" --timestamp',
    )
  })

  it("signs each binary with the hardened runtime under the identifier the keychain helper and clients expect", () => {
    expect(signer).toContain("codesign --force --options runtime --timestamp --keychain")
    expect(signer).not.toContain("--deep --force")
    expect(signer).not.toMatch(/codesign --force[^\n]*--deep/)
    const swift = readFileSync(path.join(REPO_ROOT, "packages/keychain-helper/main.swift"), "utf8")
    for (const [binary, identifier] of [
      ["ellmgate-engine", "au.com.ellmgate.engine"],
      ["ellmgate-tui", "au.com.ellmgate.tui"],
      ["ellmgate-netproxy", "au.com.ellmgate.netproxy"],
      ["ellmgate-keychain-helper", "com.vindcom.ellmgate.keychain-helper"],
      ["ellmgate-logdir", "au.com.ellmgate.logdir"],
    ] as const) {
      expect(signer).toContain(`${binary}:${identifier}`)
      expect(build).toContain(`"$STAGE/bin-root/${binary}"`)
    }
    expect(swift).toContain('"au.com.ellmgate.engine"')
    expect(swift).toContain('"au.com.ellmgate.tui"')
    expect(swift).toContain('"au.com.ellmgate.agent"')
    expect(readFileSync(path.join(REPO_ROOT, "packages/keychain-helper/build.sh"), "utf8")).toContain(
      'SIGN_IDENTIFIER="com.vindcom.ellmgate.keychain-helper"',
    )
  })

  it("signs nested code before the app and gives entitlements to the app alone", () => {
    expect(signer.indexOf('sign_nested_code "$APP"')).toBeLessThan(
      signer.indexOf('sign_code --entitlements "$ENTITLEMENTS" -- "$APP"'),
    )
    expect(signer.match(/--entitlements "\$ENTITLEMENTS"/g)).toHaveLength(1)
    expect(signer).toContain('find "$1/Contents" -depth')
    const sign = stepNamed("macos-pkg", "Sign every binary and the app inside out with the hardened runtime").run
    expect(sign).toContain("--entitlements packages/desktop/src-tauri/macos/hardened-runtime.plist")
  })

  it("verifies against the same release team requirement the release builds enforce", () => {
    const rust = readFileSync(path.join(REPO_ROOT, "packages/local-storage-rs/src/release_executable.rs"), "utf8")
    expect(rust).toContain('const DEVELOPER_ID_LEAF_OID: &str = "1.2.840.113635.100.6.1.13";')
    expect(rust).toContain(
      'anchor apple generic and certificate leaf[field.{DEVELOPER_ID_LEAF_OID}] /* exists */ and certificate leaf[subject.OU] = \\"{RELEASE_TEAM_ID}\\"',
    )
    expect(signer).toContain("DEVELOPER_ID_LEAF_OID=1.2.840.113635.100.6.1.13")
    expect(signer).toContain(
      'anchor apple generic and certificate leaf[field.%s] /* exists */ and certificate leaf[subject.OU] = "%s"',
    )
    expect(signer).toContain('codesign --verify --strict "-R=$(release_requirement)"')
    expect(signer).toContain('[ "$signed_team" = "$TEAM" ]')
    expect(signer).toContain("pkgutil --check-signature")
    expect(signer).toContain("spctl --assess -vvv --type install")
    expect(signer).toContain("spctl --assess -vvv --type execute")
    expect(signer).toContain("xcrun stapler validate")
    expect(signer).toContain('verify_binaries "$WORK/expanded/engine.pkg/Payload"')
  })

  it("refuses a malformed team, a missing keychain or a missing command before touching any code", async () => {
    const run = async (...args: string[]) => {
      const child = Bun.spawn(["sh", path.join(MACOS, "release-signing.sh"), ...args], {
        stdout: "pipe",
        stderr: "pipe",
      })
      return { code: await child.exited, stderr: await new Response(child.stderr).text() }
    }
    expect((await run()).code).toBe(2)
    expect((await run("notarise")).code).toBe(2)
    const team = await run("verify-pkg", "--team", "short", "Ellmgate.pkg")
    expect(team.code).toBe(1)
    expect(team.stderr).toContain("--team must be a ten-character Apple team ID")
    const keychain = await run(
      "sign-payload",
      "--keychain",
      path.join(MACOS, "missing.keychain-db"),
      "--identity",
      "0000",
      "--team",
      "ABCDE12345",
      "--entitlements",
      path.join(REPO_ROOT, "packages/desktop/src-tauri/macos/hardened-runtime.plist"),
      "Ellmgate.app",
      "bin",
    )
    expect(keychain.code).toBe(1)
    expect(keychain.stderr).toContain("--keychain must be a keychain file")
  })

  it("pins one release team across the engine, the keychain helper, the clients and the fixture", () => {
    const team = releaseTeam()
    expect(team).toMatch(/^[A-Z0-9]{10}$/)
    const swift = readFileSync(path.join(REPO_ROOT, "packages/keychain-helper/main.swift"), "utf8")
    expect(swift).toContain(`let EXPECTED_CALLER_TEAM = "${team}"`)
    const client = readFileSync(
      path.join(REPO_ROOT, "packages/platform-core/src/security/keychain-helper-client.ts"),
      "utf8",
    )
    expect(client).toContain(`export const RELEASE_TEAM_ID = "${team}"`)
    const fixture = z
      .object({ releaseTeamId: z.string() })
      .parse(
        JSON.parse(
          readFileSync(
            path.join(REPO_ROOT, "packages/platform-core/test/fixtures/keychain-helper/designated-requirement.json"),
            "utf8",
          ),
        ),
      )
    expect(fixture.releaseTeamId).toBe(team)
  })

  it("signs only a payload whose archive and binary hashes match what macos-build recorded", () => {
    const build = signingJob("macos-build")
    const keys = ["payload", "engine", "tui", "netproxy", "keychain_helper", "logdir"]
    for (const key of keys) {
      expect(build.outputs?.[`${key}_sha256`]).toBe(`\${{ steps.pack.outputs.${key}_sha256 }}`)
    }
    const pack = stepNamed("macos-build", "Pack the unsigned app and binaries").run ?? ""
    expect(pack.indexOf("ditto -c -k")).toBeLessThan(pack.indexOf("payload_sha256="))
    const check = stepNamed("macos-pkg", "Check the payload is the one macos-build packed, then unpack it")
    for (const key of keys) {
      expect(check.env?.[`${key.toUpperCase()}_SHA256`]).toBe(`\${{ needs.macos-build.outputs.${key}_sha256 }}`)
    }
    const run = check.run ?? ""
    expect(run.indexOf('check "$archive" "$PAYLOAD_SHA256"')).toBeLessThan(run.indexOf("ditto -x -k"))
    for (const name of [
      "ellmgate-engine",
      "ellmgate-tui",
      "ellmgate-netproxy",
      "ellmgate-keychain-helper",
      "ellmgate-logdir",
    ]) {
      expect(run.indexOf(`check "$RUNNER_TEMP/payload/bin/${name}"`)).toBeGreaterThan(run.indexOf("ditto -x -k"))
    }
    const names = signingJob("macos-pkg").steps.map((step) => step.name)
    expect(names.indexOf("Check the payload is the one macos-build packed, then unpack it")).toBeLessThan(
      names.indexOf("Import the signing certificates into a temporary keychain"),
    )
  })
})
