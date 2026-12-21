import { describe, expect, it } from "bun:test"
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import path from "node:path"
import { REPO_ROOT } from "@ellmgate-ai/script"
import { createScratchDirSync, removeScratchDirSync } from "../../packages/platform-core/src/testing/scratch-dir"
import {
  APPARMOR_PROFILE,
  APPARMOR_PROFILE_SOURCE,
  BASE_DEB_SCRIPTS,
  BASE_GLIBC_FLOOR,
  BASE_RPM_REQUIRES,
  BASE_RPM_SCRIPTS,
  basePayload,
  debControl,
  debFields,
  DESKTOP_GLIBC_FLOOR,
  desktopPayload,
  HOMEPAGE,
  ICON_NAME,
  LICENCE,
  LINUX_PACKAGES,
  metainfoRelease,
  ownedDirectories,
  payloadFor,
  LOGDIR_HELPER,
  MACHINE_SERVICE_DIRECTORY,
  MACHINE_SERVICES_MARKER,
  MACHINE_UNITS_MARKER,
  machineServicePayload,
  machineUnitNames,
  renderMachineServices,
  SELINUX_MODULE,
  SYSTEMD_UNIT_DIRECTORY,
  SETUID_FILES,
  PACKAGE_FORMATS,
  PACKAGES,
  renderMetainfo,
  renderScript,
  rpmSpec,
  SCALABLE_ICON_SOURCE,
  SMALL_ICON_SIZES,
  SPLIT_DEB_VERSION,
  STOP_ENGINES_MARKER,
  VENDOR,
} from "./linux-layout"
import { textElement } from "./markup"

const BINARIES = {
  engine: "/b/engine",
  tui: "/b/tui",
  netproxy: "/b/netproxy",
  logdir: "/b/ellmgate-logdir",
  selinuxModule: "/b/ellmgate_logdir.pp",
}
const DESKTOP = "/b/desktop"
const LINUX = path.join(REPO_ROOT, "packaging/linux")
const read = (relative: string) => readFileSync(path.join(LINUX, relative), "utf8")
const STOP = read("stop-engines.sh")
const SERVICES = read("machine-services.sh")
const GUI_LIBRARIES = /webkit|gtk|appindicator|notify/i
const BASE_SCRIPT_FILES = [...BASE_DEB_SCRIPTS, ...BASE_RPM_SCRIPTS].map(([, file]) => file)

describe("package names", () => {
  it("keeps the base package named ellmgate, as the single package before it was", () => {
    expect(PACKAGES.base.name).toBe("ellmgate")
    expect(PACKAGES.desktop.name).toBe("ellmgate-desktop")
  })
})

describe("ellmgate payload", () => {
  const payload = basePayload(BINARIES, REPO_ROOT)

  it("installs the engine, TUI and netproxy side by side in /usr/bin", () => {
    const executables = payload.filter((file) => file.target.startsWith("/usr/bin/"))
    expect(executables.map((file) => [file.target, file.source, file.mode])).toEqual([
      ["/usr/bin/ellmgate-engine", "/b/engine", 0o755],
      ["/usr/bin/ellmgate-tui", "/b/tui", 0o755],
      ["/usr/bin/ellmgate-netproxy", "/b/netproxy", 0o755],
    ])
  })

  it("carries no desktop app, desktop entry or icons", () => {
    expect(payload.some((file) => file.target === "/usr/bin/ellmgate")).toBe(false)
    expect(payload.some((file) => file.target.startsWith("/usr/share/applications/"))).toBe(false)
    expect(payload.some((file) => file.target.startsWith("/usr/share/icons/"))).toBe(false)
  })

  it("ships no engine config schema, because the engine reads only signed managed config", () => {
    expect(payload.some((file) => file.target.includes("schema"))).toBe(false)
  })

  it("carries the AppArmor profile that lets the Desktop and the engine create user namespaces, unconfined otherwise", () => {
    const profile = payload.find((file) => file.target === APPARMOR_PROFILE_SOURCE)
    expect(profile?.mode).toBe(0o644)
    expect(profile?.source).toBe(path.join(REPO_ROOT, "packaging/linux/apparmor/ellmgate"))
    const text = read("apparmor/ellmgate")
    expect(text.split("\n")[0]).toBe("abi <abi/4.0>,")
    expect(text).toContain("profile ellmgate /usr/bin/ellmgate flags=(unconfined) {\n  userns,\n")
    expect(text).toContain("profile ellmgate-engine /usr/bin/ellmgate-engine flags=(unconfined) {\n  userns,\n")
    expect(text.match(/^profile /gm)).toHaveLength(2)
    expect(text).not.toMatch(/^\s*#/m)
    expect(text).not.toMatch(/capability|mount|ptrace|\bux\b|\bpix\b/)
  })

  it("installs and loads the AppArmor profile only where AppArmor knows user namespace rules, and removes it with the package", () => {
    const postinst = read("deb/postinst")
    expect(postinst).toContain(`APPARMOR_SOURCE=${APPARMOR_PROFILE_SOURCE}`)
    expect(postinst).toContain(`APPARMOR_PROFILE=${APPARMOR_PROFILE}`)
    expect(postinst).toContain("[ -f /etc/apparmor.d/abi/4.0 ] || return 0")
    expect(postinst).toContain('install -m 0644 -o root -g root "$APPARMOR_SOURCE" "$APPARMOR_PROFILE"')
    expect(postinst).toContain('apparmor_parser -r -T -W "$APPARMOR_PROFILE"')
    expect(postinst).toMatch(/configure\)\n\s+prepare_log_directory\n\s+install_apparmor_profile\n/)
    expect(postinst).not.toMatch(/sysctl|apparmor_restrict_unprivileged_userns/)
    const prerm = read("deb/prerm")
    const removal = prerm.slice(prerm.indexOf("  remove)"), prerm.indexOf("upgrade | failed-upgrade | deconfigure)"))
    expect(removal).toContain("unload_apparmor_profile")
    expect(prerm).toContain('apparmor_parser -R "$APPARMOR_PROFILE"')
    expect(read("deb/postrm")).toContain('  remove)\n    rm -f "$APPARMOR_PROFILE"\n')
    for (const [, file] of BASE_RPM_SCRIPTS) expect(read(file)).not.toContain("apparmor")
  })

  it("installs the enrolment helper the maintainer scripts call", () => {
    const helper = payload.find((file) => file.target === "/usr/lib/ellmgate/ellmgate-enrollment-policy")
    expect(helper?.mode).toBe(0o755)
    expect(read("deb/postinst")).toContain("HELPER=/usr/lib/ellmgate/ellmgate-enrollment-policy")
    expect(read("rpm/post.sh")).toContain("HELPER=/usr/lib/ellmgate/ellmgate-enrollment-policy")
  })

  it("installs the log folder helper and the tmpfiles rule the maintainer scripts apply", () => {
    const helper = payload.find((file) => file.target === "/usr/lib/ellmgate/ellmgate-log-folder")
    expect(helper?.mode).toBe(0o755)
    expect(helper?.source).toBe(path.join(REPO_ROOT, "packaging/mdm/common/ellmgate-log-folder.sh"))
    const tmpfiles = payload.find((file) => file.target === "/usr/lib/tmpfiles.d/ellmgate.conf")
    expect(tmpfiles?.mode).toBe(0o644)
    expect(readFileSync(tmpfiles?.source ?? "", "utf8")).toBe(
      "d /var/log/ellmgate 0755 root root -\n" +
        "f /var/log/ellmgate/.ellmgate-machine-logs 0644 root root - ellmgate-machine-logs:v1\\n\n",
    )
  })

  it("installs the log folder helper set-user-ID root, and it is the only set-user-ID file", () => {
    const helper = payload.find((file) => file.target === LOGDIR_HELPER)
    expect(LOGDIR_HELPER).toBe("/usr/libexec/ellmgate/ellmgate-logdir")
    expect(helper?.source).toBe("/b/ellmgate-logdir")
    expect(helper?.mode).toBe(0o4755)
    expect(helper?.formats).toBeUndefined()
    expect(SETUID_FILES).toEqual([LOGDIR_HELPER])
    const privileged = [...payload, ...desktopPayload(DESKTOP, REPO_ROOT)].filter((file) => file.mode & 0o6000)
    expect(privileged.map((file) => file.target)).toEqual([...SETUID_FILES])
  })

  it("ships the SELinux module in the rpm only", () => {
    const module = payload.find((file) => file.target === SELINUX_MODULE)
    expect(SELINUX_MODULE).toBe("/usr/share/selinux/packages/ellmgate_logdir.pp")
    expect(module?.source).toBe("/b/ellmgate_logdir.pp")
    expect(module?.mode).toBe(0o644)
    expect(payloadFor(payload, "rpm").map((file) => file.target)).toContain(SELINUX_MODULE)
    expect(payloadFor(payload, "deb").map((file) => file.target)).not.toContain(SELINUX_MODULE)
    expect(payloadFor(payload, "deb").map((file) => file.target)).toContain(LOGDIR_HELPER)
  })

  it("owns only its own directories", () => {
    expect(ownedDirectories(PACKAGES.base.name, payload)).toEqual([
      "/usr/libexec/ellmgate",
      "/usr/lib/ellmgate",
      "/usr/share/doc/ellmgate",
    ])
    expect(ownedDirectories(PACKAGES.base.name, payload)).not.toContain("/usr/share/selinux/packages")
  })
})

describe("ellmgate-desktop payload", () => {
  const payload = desktopPayload(DESKTOP, REPO_ROOT)

  it("installs only the desktop app in /usr/bin", () => {
    const executables = payload.filter((file) => file.target.startsWith("/usr/bin/"))
    expect(executables.map((file) => [file.target, file.source, file.mode])).toEqual([
      ["/usr/bin/ellmgate", "/b/desktop", 0o755],
    ])
  })

  it("launches the desktop entry the AppStream metadata names", () => {
    const metainfo = readFileSync(
      path.join(REPO_ROOT, "packages/desktop/src-tauri/linux/ellmgate.metainfo.xml"),
      "utf8",
    )
    expect(payload.some((file) => file.target === "/usr/share/applications/Ellmgate.desktop")).toBe(true)
    expect(payload.some((file) => file.target === "/usr/share/metainfo/ai.vindcom.ellmgate.metainfo.xml")).toBe(true)
    expect(metainfo).toContain('<launchable type="desktop-id">Ellmgate.desktop</launchable>')
    const entry = read("Ellmgate.desktop")
    expect(entry).toContain("Exec=ellmgate %u")
    expect(entry).toContain("MimeType=x-scheme-handler/ellmgate;")
  })

  it("declares every configured deep-link scheme for the installed app, so the app skips registering it per user", () => {
    const tauriConfig = JSON.parse(
      readFileSync(path.join(REPO_ROOT, "packages/desktop/src-tauri/tauri.conf.json"), "utf8"),
    ) as { plugins: { "deep-link": { desktop: { schemes: string[] } } } }
    const entry = read("Ellmgate.desktop")
    const program = entry.match(/^Exec=(\S+)/m)?.[1]
    const mimeTypes = entry.match(/^MimeType=(.*)$/m)?.[1]?.split(";") ?? []
    expect(payload.find((file) => file.target === `/usr/bin/${program}`)?.mode).toBe(0o755)
    for (const scheme of tauriConfig.plugins["deep-link"].desktop.schemes) {
      expect(mimeTypes).toContain(`x-scheme-handler/${scheme}`)
    }
  })

  it("leaves the enrolment helper and maintainer scripts to the ellmgate package", () => {
    expect(payload.some((file) => file.target.startsWith("/usr/lib/ellmgate"))).toBe(false)
    expect(PACKAGES.desktop.maintainerScripts).toBe(false)
    expect(PACKAGES.base.maintainerScripts).toBe(true)
  })

  it("owns only its own directories", () => {
    expect(ownedDirectories(PACKAGES.desktop.name, payload)).toEqual(["/usr/share/doc/ellmgate-desktop"])
  })
})

describe("both payloads", () => {
  const payloads = [...basePayload(BINARIES, REPO_ROOT), ...desktopPayload(DESKTOP, REPO_ROOT)]

  it("take every non-binary file from the repository", () => {
    for (const file of payloads.filter((entry) => !entry.source.startsWith("/b/"))) {
      expect(existsSync(file.source)).toBe(true)
    }
  })

  it("never install the same path twice, so either package can be removed alone", () => {
    const targets = payloads.map((file) => file.target)
    expect(new Set(targets).size).toBe(targets.length)
  })

  it("install machine-wide under /usr, never into a user folder or /opt", () => {
    for (const file of payloads) expect(file.target).toMatch(/^\/usr\/(bin|lib|libexec|share)\//)
  })
})

describe("dependencies", () => {
  it("keep the ellmgate package free of GUI libraries so headless servers can install it", () => {
    expect(PACKAGES.base.debDepends.filter((name) => GUI_LIBRARIES.test(name))).toEqual([])
    expect(BASE_RPM_REQUIRES.filter((name) => GUI_LIBRARIES.test(name))).toEqual([])
  })

  it("declare the glibc floor each binary is built for", () => {
    expect(BASE_GLIBC_FLOOR).toBe("2.28")
    expect(DESKTOP_GLIBC_FLOOR).toBe("2.35")
    expect(PACKAGES.base.debDepends).toContain("libc6 (>= 2.28)")
    expect(BASE_RPM_REQUIRES).toContain("glibc >= 2.28")
    expect(PACKAGES.desktop.debDepends).toContain("libc6 (>= 2.35)")
  })

  it("need the D-Bus library the engine keyring links and bubblewrap for the sandbox", () => {
    expect(PACKAGES.base.debDepends).toEqual(expect.arrayContaining(["libdbus-1-3", "bubblewrap", "ca-certificates"]))
    expect(BASE_RPM_REQUIRES).toEqual(expect.arrayContaining(["dbus-libs", "bubblewrap", "ca-certificates", "p11-kit-trust"]))
  })

  it("tie ellmgate-desktop to the ellmgate package of exactly the same version", () => {
    expect(debFields("desktop", "0.1.0~dev.1-1")[0]).toEqual([
      "Depends",
      `ellmgate (= 0.1.0~dev.1-1), ${PACKAGES.desktop.debDepends.join(", ")}`,
    ])
    expect(debFields("base", "0.1.0-1")).toEqual([["Depends", PACKAGES.base.debDepends.join(", ")]])
    expect(BASE_RPM_REQUIRES.some((name) => name.startsWith("ellmgate"))).toBe(false)
  })

  it("let ellmgate-desktop take over the desktop files of the earlier single ellmgate package on Debian", () => {
    const fields = Object.fromEntries(debFields("desktop", "0.2.0-1"))
    expect(SPLIT_DEB_VERSION).toBe("0.1.0~")
    expect(fields.Breaks).toBe("ellmgate (<< 0.1.0~)")
    expect(fields.Replaces).toBe("ellmgate (<< 0.1.0~)")
    expect(fields.Conflicts).toBeUndefined()
  })

  it("add no Obsoletes or Conflicts on rpm, so the ellmgate package is upgraded in place and never erased", () => {
    expect(BASE_RPM_REQUIRES.some((name) => /obsoletes|conflicts/i.test(name))).toBe(false)
  })

  it("name WebKitGTK 4.1, which Tauri 2 links", () => {
    expect(PACKAGES.desktop.debDepends).toContain("libwebkit2gtk-4.1-0")
  })

  it("pull in desktop-file-utils for ellmgate-desktop, whose dpkg trigger indexes the ellmgate: scheme handler", () => {
    expect(PACKAGES.desktop.debDepends).toContain("desktop-file-utils")
    expect(PACKAGES.base.debDepends).not.toContain("desktop-file-utils")
  })
})

describe("Linux package formats", () => {
  it("ships ellmgate as a deb and an rpm and ellmgate-desktop as a deb only, for Debian and Ubuntu", () => {
    expect(LINUX_PACKAGES).toEqual(["base", "desktop"])
    expect(PACKAGES.base.formats).toEqual(PACKAGE_FORMATS)
    expect(PACKAGES.desktop.formats).toEqual(["deb"])
  })

  it("has no Desktop rpm profile, private WebView runtime or per-EL Desktop build", () => {
    const layout = readFileSync(path.join(REPO_ROOT, "packaging/tools/linux-layout.ts"), "utf8")
    for (const gone of [
      "DESKTOP_BUILDS",
      "DESKTOP_RPM_PROFILES",
      "WEBVIEW_RUNTIME",
      "webkit2gtk4.1",
      "ellmgate-webview-runtime",
    ]) {
      expect({ gone, present: layout.includes(gone) }).toEqual({ gone, present: false })
    }
    expect("rpmRequires" in PACKAGES.desktop).toBe(false)
    expect(existsSync(path.join(LINUX, "webview-runtime"))).toBe(false)
    expect(existsSync(path.join(LINUX, "build-desktop.sh"))).toBe(false)
  })
})

describe("maintainer scripts", () => {
  it("inlines the engine stop into every script that needs it", () => {
    const template = read("deb/prerm")
    const rendered = renderScript(template, STOP)
    expect(template).toContain(STOP_ENGINES_MARKER)
    expect(rendered).not.toContain(STOP_ENGINES_MARKER)
    expect(rendered).toContain("stop_ellmgate_engines() {")
    expect(renderScript("echo plain\n", STOP)).toBe("echo plain\n")
  })

  it("stops engines before files are replaced or removed", () => {
    expect(read("deb/preinst")).toMatch(/install \| upgrade\) stop_ellmgate_engines/)
    expect(read("deb/prerm")).toMatch(
      /upgrade \| failed-upgrade \| deconfigure\)\n\s+stop_ellmgate_machine_services\n\s+stop_ellmgate_engines/,
    )
    expect(read("deb/prerm")).toMatch(/ {2}remove\)\n\s+disable_ellmgate_machine_services\n\s+stop_ellmgate_engines/)
    expect(read("rpm/pre.sh")).toContain('if [ "${1:-1}" -ge 2 ]; then\n  stop_ellmgate_engines')
    expect(read("rpm/preun.sh")).toContain(
      'if [ "${1:-0}" -eq 0 ]; then\n  disable_ellmgate_machine_services\n  stop_ellmgate_engines',
    )
  })

  it("unenrols only on final removal, never on an upgrade of the same package name", () => {
    const prerm = read("deb/prerm")
    const others = "upgrade | failed-upgrade | deconfigure)"
    const removal = prerm.slice(prerm.indexOf("  remove)"), prerm.indexOf(others))
    expect(removal).toContain("unenroll --machine --yes")
    expect(prerm.slice(prerm.indexOf(others))).not.toContain("unenroll")
    expect(prerm.match(/unenroll/g)?.length).toBe(1)
    expect(read("rpm/preun.sh")).toMatch(/if \[ "\$\{1:-0\}" -eq 0 \]; then[\s\S]*unenroll --machine --yes[\s\S]*fi/)
    expect(read("legacy/rpm-postun.sh")).toContain('if [ "${1:-0}" -eq 0 ]; then')
  })

  it("keeps the machine policy in /etc/ellmgate unless the deb is purged", () => {
    expect(read("deb/postrm")).toMatch(/purge\)\n\s+rm -f "\$DIRECTORY\/enrollment.json"/)
    expect(BASE_RPM_SCRIPTS.map(([scriptlet]) => scriptlet)).toEqual(["pre", "preun", "post", "postun"])
    expect(read("rpm/postun.sh")).not.toContain("/etc/ellmgate")
    for (const [, file] of BASE_RPM_SCRIPTS) expect(read(file)).not.toContain("rm -f")
  })

  it("creates the machine log folder root-owned and writable only by root from the ellmgate base package scripts", () => {
    for (const script of ["deb/postinst", "rpm/post.sh"]) {
      const text = read(script)
      expect(text).toContain("LOGS=/var/log/ellmgate")
      expect(text).toContain("LOG_FOLDER=/usr/lib/ellmgate/ellmgate-log-folder")
      expect(text).toContain("TMPFILES=/usr/lib/tmpfiles.d/ellmgate.conf")
      expect(text).toContain('"$LOG_FOLDER" "$LOGS" 0 0')
      expect(text).toContain('systemd-tmpfiles --create "$TMPFILES"')
      expect(text.indexOf('"$LOG_FOLDER"')).toBeLessThan(text.indexOf("systemd-tmpfiles --create"))
      expect(text.indexOf('"$LOG_FOLDER"')).toBeLessThan(text.indexOf('"$HELPER" redeem'))
      expect(text).not.toContain("install -d")
      expect(text).not.toContain("chmod")
    }
    expect(read("rpm/post.sh")).toContain('"$LOG_FOLDER" "$LOGS" 0 0 || exit 1')
    expect(read("deb/postinst")).toMatch(/configure\)\n\s+prepare_log_directory/)
    expect(PACKAGES.desktop.maintainerScripts).toBe(false)
  })

  it("keeps the machine log folder when the package is removed or purged", () => {
    for (const script of ["deb/prerm", "deb/postrm", "rpm/preun.sh", "rpm/pre.sh"]) {
      expect(read(script)).not.toContain("/var/log")
    }
    expect(read("rpm/postun.sh")).not.toMatch(/\brm\b|rmdir/)
  })

  it("loads the SELinux module before the log folder is created and labels the folder and the helper", () => {
    const post = read("rpm/post.sh")
    expect(post).toContain(`SELINUX_MODULE=${SELINUX_MODULE}`)
    expect(post).toContain(`LOGDIR_HELPER=${LOGDIR_HELPER}`)
    expect(post).toContain('semodule -i "$SELINUX_MODULE"')
    expect(post).toContain('restorecon "$LOGS" "$MARKER" "$LOGDIR_HELPER"')
    expect(post).not.toContain("restorecon -R")
    expect(post.indexOf("semodule -i")).toBeLessThan(post.indexOf('"$LOG_FOLDER" "$LOGS"'))
    expect(post.indexOf('"$LOG_FOLDER" "$LOGS"')).toBeLessThan(post.lastIndexOf("relabel_log_folders"))
    expect(post).not.toMatch(/setenforce|selinux=0|SELINUX=disabled|permissive/i)
    for (const script of ["deb/postinst", "deb/postrm", "deb/prerm", "deb/preinst"]) {
      expect(read(script)).not.toContain("semodule")
    }
  })

  it("removes the SELinux module only when the rpm is erased, never on an upgrade", () => {
    const postun = read("rpm/postun.sh")
    expect(postun).toContain("MODULE=ellmgate_logdir")
    expect(postun).toMatch(/if \[ "\$\{1:-0\}" -eq 0 \][^\n]*; then[\s\S]*semodule -r "\$MODULE"[\s\S]*fi/)
    expect(postun).toContain('restorecon "$LOGS" "$MARKER"')
    expect(postun).not.toContain("restorecon -R")
  })

  it.skipIf(process.platform === "win32")(
    "relabels the root, the marker, the helper and each numeric folder without descending into them",
    async () => {
      const work = createScratchDirSync("ellmgate-relabel-")
      try {
        const logs = path.join(work.path, "logs")
        const bin = path.join(work.path, "bin")
        const calls = path.join(work.path, "calls")
        mkdirSync(path.join(logs, "1000", "nested"), { recursive: true })
        mkdirSync(path.join(logs, "notes"))
        mkdirSync(path.join(logs, "12a"))
        writeFileSync(path.join(logs, "1002"), "")
        symlinkSync(path.join(logs, "notes"), path.join(logs, "1001"))
        mkdirSync(bin)
        writeFileSync(path.join(bin, "restorecon"), `#!/bin/sh\nprintf '%s\\n' "$*" >> "${calls}"\n`, { mode: 0o755 })
        for (const [script, expected] of [
          ["rpm/post.sh", `${logs} ${logs}/.ellmgate-machine-logs /helper`],
          ["rpm/postun.sh", `${logs} ${logs}/.ellmgate-machine-logs`],
        ] as const) {
          rmSync(calls, { force: true })
          const text = read(script)
          const start = text.indexOf("relabel_log_folders() {")
          const body = text.slice(start, text.indexOf("\n}\n", start) + 3)
          const program = `LOGS='${logs}'\nMARKER="$LOGS/.ellmgate-machine-logs"\nLOGDIR_HELPER=/helper\n${body}relabel_log_folders\n`
          const child = Bun.spawn(["sh", "-c", program], {
            env: { PATH: `${bin}:/usr/bin:/bin` },
            stderr: "pipe",
          })
          expect(await child.exited).toBe(0)
          expect(readFileSync(calls, "utf8").trim().split("\n")).toEqual([expected, `${logs}/1000`])
        }
      } finally {
        removeScratchDirSync(work)
      }
    },
  )

  it("matches engines by executable path so other Ellmgate processes keep running", () => {
    expect(STOP).toContain("ELLMGATE_ENGINE=/usr/bin/ellmgate-engine")
    expect(STOP).toContain('readlink "$ellmgate_proc/exe"')
    expect(STOP).not.toContain("pkill")
    expect(STOP).not.toContain("killall")
  })

  it("never lets an environment variable choose the binary root runs", () => {
    for (const file of BASE_SCRIPT_FILES) expect(read(file)).not.toContain("ELLMGATE_CLI")
  })

  it("renders deb and rpm scripts that the shell parses", async () => {
    for (const file of [...BASE_SCRIPT_FILES, "legacy/rpm-postun.sh"]) {
      const rendered = renderScript(read(file), STOP, SERVICES)
      expect(rendered).not.toContain(MACHINE_SERVICES_MARKER)
      const child = Bun.spawn(["sh", "-n"], { stdin: new TextEncoder().encode(rendered), stderr: "pipe" })
      expect(await child.exited).toBe(0)
    }
  })
})

describe("package metadata", () => {
  it("writes a deb control file with the given fields", () => {
    const control = debControl({
      identity: PACKAGES.base,
      version: "0.1.0~dev.1-1",
      architecture: "amd64",
      installedSizeKiB: 12,
      fields: debFields("base", "0.1.0~dev.1-1"),
    })
    expect(control).toContain("Package: ellmgate\n")
    expect(control).toContain("Version: 0.1.0~dev.1-1\n")
    expect(control).toContain("Architecture: amd64\n")
    expect(control).toContain(`Depends: ${PACKAGES.base.debDepends.join(", ")}\n`)
    expect(control).toContain("Maintainer: VINDCOM <support@vindcom.com.au>\n")
    expect(control.endsWith("\n")).toBe(true)
    const desktop = debControl({
      identity: PACKAGES.desktop,
      version: "0.1.0-1",
      architecture: "amd64",
      installedSizeKiB: 12,
      fields: debFields("desktop", "0.1.0-1"),
    })
    expect(desktop).toContain("Package: ellmgate-desktop\n")
    expect(desktop).toContain("Breaks: ellmgate (<< 0.1.0~)\nReplaces: ellmgate (<< 0.1.0~)\n")
  })

  it("writes the ellmgate rpm spec with the glibc floor, scriptlets and root-owned files", () => {
    const spec = rpmSpec({
      identity: PACKAGES.base,
      version: "0.1.0~dev.1",
      release: "1",
      architecture: "x86_64",
      requires: BASE_RPM_REQUIRES,
      payload: basePayload(BINARIES, REPO_ROOT),
      scriptlets: [
        ["pre", "echo pre\n"],
        ["preun", "echo preun\n"],
        ["post", "echo post\n"],
      ],
    })
    expect(spec).toContain("Name: ellmgate\n")
    expect(spec).toContain("Version: 0.1.0~dev.1\nRelease: 1\n")
    expect(spec).toContain("AutoReqProv: no")
    expect(spec).toContain("Requires: glibc >= 2.28\n")
    for (const name of BASE_RPM_REQUIRES) expect(spec).toContain(`Requires: ${name}\n`)
    expect(spec).toContain("%pre\necho pre\n")
    expect(spec).toContain("%preun\necho preun\n")
    expect(spec).toContain("%post\necho post\n")
    expect(spec).not.toContain("%postun")
    expect(spec).toContain("%attr(0755,root,root) /usr/bin/ellmgate-engine")
    expect(spec).toContain("%files\n%defattr(-,root,root,0755)\n")
    expect(spec).toContain("%attr(0755,root,root) %dir /usr/lib/ellmgate\n")
    expect(spec).toContain("%attr(0755,root,root) %dir /usr/share/doc/ellmgate\n")
    expect(spec).toContain("%attr(0755,root,root) %dir /usr/libexec/ellmgate\n")
    expect(spec).not.toContain("%dir /usr/share/selinux")
    expect(spec).toContain(`%attr(4755,root,root) ${LOGDIR_HELPER}\n`)
    expect(spec).toContain(`%attr(0644,root,root) ${SELINUX_MODULE}\n`)
    expect(spec.match(/%attr\([0-7]*[4-7][0-7]{3},/g)).toEqual(["%attr(4755,"])
    expect(spec).not.toMatch(/^%dir /m)
    expect(spec).not.toContain("%dir /usr/bin")
  })
})

describe("ellmgate-desktop branding", () => {
  const payload = desktopPayload(DESKTOP, REPO_ROOT)
  const metainfo = readFileSync(path.join(REPO_ROOT, "packages/desktop/src-tauri/linux/ellmgate.metainfo.xml"), "utf8")

  function pngSize(file: string): string {
    const bytes = readFileSync(file)
    return `${bytes.readUInt32BE(16)}x${bytes.readUInt32BE(20)}`
  }

  it("installs the full hicolor icon set, each PNG at the size its folder names, plus the scalable icon", () => {
    const icons = payload.filter((file) => file.target.startsWith("/usr/share/icons/"))
    expect(icons.map((file) => file.target)).toEqual([
      "/usr/share/icons/hicolor/16x16/apps/ellmgate.png",
      "/usr/share/icons/hicolor/48x48/apps/ellmgate.png",
      "/usr/share/icons/hicolor/32x32/apps/ellmgate.png",
      "/usr/share/icons/hicolor/64x64/apps/ellmgate.png",
      "/usr/share/icons/hicolor/128x128/apps/ellmgate.png",
      "/usr/share/icons/hicolor/256x256/apps/ellmgate.png",
      "/usr/share/icons/hicolor/512x512/apps/ellmgate.png",
      "/usr/share/icons/hicolor/scalable/apps/ellmgate.svg",
    ])
    for (const icon of icons.filter((file) => file.target.endsWith(".png"))) {
      expect(pngSize(icon.source)).toBe(icon.target.split("/")[5] ?? "")
      expect(icon.mode).toBe(0o644)
    }
    const scalable = icons.at(-1)
    expect(scalable?.source).toBe(path.join(REPO_ROOT, SCALABLE_ICON_SOURCE))
    expect(readFileSync(scalable?.source ?? "", "utf8")).toStartWith("<svg ")
    expect(SMALL_ICON_SIZES).toEqual([16, 48])
    expect(basePayload(BINARIES, REPO_ROOT).some((file) => file.target.startsWith("/usr/share/icons/"))).toBe(false)
  })

  it("names the stock icon, the help page and the same licence identifier as the rpm", () => {
    expect(metainfo).toContain(textElement("icon", { type: "stock" }, ICON_NAME))
    expect(read("Ellmgate.desktop")).toContain(`Icon=${ICON_NAME}\n`)
    expect(metainfo).toContain(textElement("project_license", {}, LICENCE))
    expect(LICENCE).toBe("LicenseRef-Ellmgate-Fair-Code")
    expect(metainfo).toContain(textElement("url", { type: "homepage" }, HOMEPAGE))
    expect(metainfo).toContain('<url type="help">https://docs.ellmgate.ai</url>')
    expect(metainfo).toContain('<developer id="ai.vindcom">\n    <name>VINDCOM</name>')
    expect(metainfo).not.toContain("<screenshots>")
  })

  it("stamps the build's release into the AppStream metadata it installs, and only there", () => {
    const stamped = payload.filter((file) => file.stampRelease)
    expect(stamped.map((file) => file.target)).toEqual(["/usr/share/metainfo/ai.vindcom.ellmgate.metainfo.xml"])
    expect(basePayload(BINARIES, REPO_ROOT).some((file) => file.stampRelease)).toBe(false)
    const rendered = renderMetainfo(metainfo, metainfoRelease("1.2.0", new Date("2026-12-07T00:00:00Z")))
    expect(rendered).toContain(
      '  <releases>\n    <release version="1.2.0" date="2026-12-07" type="stable"/>\n  </releases>\n</component>',
    )
    expect(rendered.replace(/ {2}<releases>[\s\S]*<\/releases>\n/, "")).toBe(metainfo)
  })

  it("marks pre-release builds as development releases and refuses unsafe values", () => {
    expect(metainfoRelease("0.1.0-dev.202612050101", new Date("2026-12-05T01:01:00Z"))).toEqual({
      version: "0.1.0-dev.202612050101",
      date: "2026-12-05",
      type: "development",
    })
    const release = metainfoRelease("1.0.0", new Date("2026-12-05T00:00:00Z"))
    expect(() => renderMetainfo(metainfo, { ...release, version: '1"/><x' })).toThrow("is not valid")
    expect(() => renderMetainfo(metainfo, { ...release, date: "05/12/2026" })).toThrow("YYYY-MM-DD")
    expect(() => renderMetainfo(renderMetainfo(metainfo, release), release)).toThrow("must not list releases")
    expect(() => renderMetainfo("<component/>", release)).toThrow("exactly one </component>")
  })

  it("labels the ellmgate rpm with VINDCOM as vendor and the fair-code licence", () => {
    const spec = rpmSpec({
      identity: PACKAGES.base,
      version: "1.0.0",
      release: "1",
      architecture: "x86_64",
      requires: BASE_RPM_REQUIRES,
      payload: basePayload(BINARIES, REPO_ROOT),
      scriptlets: [],
    })
    expect(spec).toContain(`Vendor: ${VENDOR}\n`)
    expect(spec).toContain(`License: ${LICENCE}\n`)
    expect(VENDOR).toBe("VINDCOM")
  })
})

describe("machine services", () => {
  const AGENT = { name: "ellmgate-example-service", binary: "/b/service", unit: "/b/service.service" }

  it("adds no service files to a package built without machine services", () => {
    const payload = basePayload(BINARIES, REPO_ROOT)
    expect(payload.some((file) => file.target.startsWith(SYSTEMD_UNIT_DIRECTORY))).toBe(false)
    expect(payload.filter((file) => file.target.startsWith(`${MACHINE_SERVICE_DIRECTORY}/`)).map((file) => file.target)).toEqual([
      LOGDIR_HELPER,
    ])
  })

  it("installs each service binary under libexec and its unit in the systemd unit folder", () => {
    const payload = basePayload({ ...BINARIES, machineServices: [AGENT] }, REPO_ROOT)
    const added = payload.filter((file) => file.source.startsWith("/b/service"))
    expect(added.map((file) => [file.target, file.source, file.mode])).toEqual([
      [`${MACHINE_SERVICE_DIRECTORY}/ellmgate-example-service`, "/b/service", 0o755],
      [`${SYSTEMD_UNIT_DIRECTORY}/ellmgate-example-service.service`, "/b/service.service", 0o644],
    ])
    expect(SETUID_FILES).not.toContain(`${MACHINE_SERVICE_DIRECTORY}/ellmgate-example-service`)
  })

  it("refuses a service whose name the maintainer scripts would not manage", () => {
    for (const name of ["example", "ellmgate-", "ellmgate-Agent", "ellmgate-a/../b", "ellmgate-a b"]) {
      expect(() => machineServicePayload([{ ...AGENT, name }])).toThrow("must be named ellmgate-<name>")
    }
  })

  it("starts services after enrolment and stops them before unenrolment or file replacement", () => {
    const postinst = read("deb/postinst")
    const configure = postinst.slice(postinst.indexOf("  configure)"), postinst.indexOf("  abort-upgrade"))
    expect(configure.trimEnd().endsWith("start_ellmgate_machine_services\n    ;;")).toBe(true)
    expect(read("rpm/post.sh").trimEnd().endsWith("start_ellmgate_machine_services")).toBe(true)
    const prerm = read("deb/prerm")
    const removal = prerm.slice(prerm.indexOf("  remove)"))
    expect(removal.indexOf("disable_ellmgate_machine_services")).toBeLessThan(removal.indexOf("unenroll"))
    const preun = read("rpm/preun.sh")
    expect(preun.indexOf("disable_ellmgate_machine_services")).toBeLessThan(preun.indexOf("unenroll"))
    expect(read("deb/postrm").match(/reload_ellmgate_machine_services/g)?.length).toBe(2)
    expect(read("rpm/postun.sh")).toContain('if [ "${1:-0}" -eq 0 ]; then\n  reload_ellmgate_machine_services\nfi')
  })

  it("manages only the units the package was built with and does nothing on hosts without systemd", () => {
    expect(SERVICES).toContain(`ELLMGATE_MACHINE_UNITS='${MACHINE_UNITS_MARKER}'`)
    expect(SERVICES).not.toContain("/usr/lib/systemd/system")
    expect(SERVICES).not.toContain("ellmgate-*.service; do")
    expect(SERVICES).toContain("[ -d /run/systemd/system ]")
    for (const name of [
      "start_ellmgate_machine_services",
      "stop_ellmgate_machine_services",
      "disable_ellmgate_machine_services",
      "reload_ellmgate_machine_services",
    ]) {
      expect(SERVICES).toContain(`${name}() {`)
    }
  })

  async function runHelpers(helpers: string): Promise<string> {
    const script = `${helpers}
systemctl() { echo "systemctl $*" >&3; }
{ start_ellmgate_machine_services; disable_ellmgate_machine_services; } 3>&1
`
    const child = Bun.spawn(["sh", "-c", script], { stdout: "pipe", stderr: "pipe" })
    expect(await child.exited).toBe(0)
    return new Response(child.stdout).text()
  }

  it("runs the helper functions to no effect when the package carries no unit", async () => {
    for (const helpers of [renderMachineServices(SERVICES, []), SERVICES]) {
      const out = await runHelpers(helpers)
      expect(out).not.toContain("enable")
      expect(out).not.toContain("restart")
      expect(out).not.toContain("disable")
    }
  })

  it("acts on exactly the rendered units and never on another unit in the systemd folder", async () => {
    const rendered = renderMachineServices(SERVICES, machineUnitNames([AGENT]))
    expect(rendered).not.toContain(MACHINE_UNITS_MARKER)
    expect(rendered).toContain("ELLMGATE_MACHINE_UNITS='ellmgate-example-service.service'")
    const out = await runHelpers(rendered)
    expect(out).toContain("systemctl enable ellmgate-example-service.service")
    expect(out).toContain("systemctl disable ellmgate-example-service.service")
    expect(out.match(/systemctl (enable|disable) /g)?.length).toBe(2)
  })

  it("renders the unit list into every maintainer script that manages services", () => {
    for (const file of BASE_SCRIPT_FILES) {
      const rendered = renderScript(read(file), STOP, SERVICES, ["ellmgate-example-service.service"])
      expect(rendered).not.toContain(MACHINE_UNITS_MARKER)
      if (read(file).includes(MACHINE_SERVICES_MARKER)) {
        expect(rendered).toContain("ELLMGATE_MACHINE_UNITS='ellmgate-example-service.service'")
      }
    }
  })

  it("refuses a unit name the scripts would not manage", () => {
    for (const unit of ["other.service", "ellmgate-a b.service", "ellmgate-x", "ellmgate-$(id).service", "ellmgate-'.service"]) {
      expect(() => renderMachineServices(SERVICES, [unit])).toThrow("must be named ellmgate-<name>.service")
    }
    expect(() => machineUnitNames([{ ...AGENT, name: "ellmgate-a;b" }])).toThrow("must be named ellmgate-<name>")
  })
})
