import path from "node:path"
import { startTag } from "./markup"

export const STOP_ENGINES_MARKER = "@ELLMGATE_STOP_ENGINES@"
export const MACHINE_SERVICES_MARKER = "@ELLMGATE_MACHINE_SERVICES@"
export const MACHINE_UNITS_MARKER = "@ELLMGATE_MACHINE_UNITS@"
export const MACHINE_SERVICE_DIRECTORY = "/usr/libexec/ellmgate"
export const SYSTEMD_UNIT_DIRECTORY = "/usr/lib/systemd/system"
export const MACHINE_SERVICE_NAME = /^ellmgate-[a-z0-9]+(?:-[a-z0-9]+)*$/
export const APPARMOR_PROFILE_SOURCE = "/usr/lib/ellmgate/ellmgate.apparmor"
export const APPARMOR_PROFILE = "/etc/apparmor.d/ellmgate"
export const MAINTAINER = "VINDCOM <support@vindcom.com.au>"
export const VENDOR = "VINDCOM"
export const HOMEPAGE = "https://ellmgate.ai"
export const LICENCE = "LicenseRef-Ellmgate-Fair-Code"
export const ICON_NAME = "ellmgate"

export const BASE_GLIBC_FLOOR = "2.28"
export const DESKTOP_GLIBC_FLOOR = "2.35"

export const LINUX_PACKAGES = ["base", "desktop"] as const
export type LinuxPackage = (typeof LINUX_PACKAGES)[number]

export type PackageIdentity = {
  readonly name: string
  readonly summary: string
  readonly description: string
}

export const PACKAGE_FORMATS = ["deb", "rpm"] as const
export type PackageFormat = (typeof PACKAGE_FORMATS)[number]

export type PackageMetadata = PackageIdentity & {
  readonly formats: readonly PackageFormat[]
  readonly debDepends: readonly string[]
  readonly maintainerScripts: boolean
}

const PRODUCT =
  "It connects to the Ellmgate deployment your organisation hosts and works only with the models, tools and policies your administrators have approved."

export const PACKAGES: Readonly<Record<LinuxPackage, PackageMetadata>> = {
  base: {
    name: "ellmgate",
    summary: "Ellmgate engine, terminal client and sandbox network proxy",
    description: `The Ellmgate agent engine, the ellmgate-tui terminal client and the sandbox network proxy, for servers and desktops alike. It needs no graphical libraries; on Debian and Ubuntu the desktop app is the ellmgate-desktop package. ${PRODUCT}`,
    formats: PACKAGE_FORMATS,
    debDepends: [`libc6 (>= ${BASE_GLIBC_FLOOR})`, "libdbus-1-3", "bubblewrap", "ca-certificates"],
    maintainerScripts: true,
  },
  desktop: {
    name: "ellmgate-desktop",
    summary: "Ellmgate desktop app",
    description: `The Ellmgate desktop app. It runs the engine installed by the ellmgate package. ${PRODUCT}`,
    formats: ["deb"],
    debDepends: [
      `libc6 (>= ${DESKTOP_GLIBC_FLOOR})`,
      "libwebkit2gtk-4.1-0",
      "libgtk-3-0",
      "libayatana-appindicator3-1",
      "libnotify4",
      "desktop-file-utils",
    ],
    maintainerScripts: false,
  },
}

export type DebField = readonly [string, string]

export const SPLIT_DEB_VERSION = "0.1.0~"

export function debFields(linuxPackage: LinuxPackage, debVersion: string): readonly DebField[] {
  const own = PACKAGES[linuxPackage].debDepends
  if (linuxPackage === "base") return [["Depends", own.join(", ")]]
  const base = PACKAGES.base.name
  return [
    ["Depends", [`${base} (= ${debVersion})`, ...own].join(", ")],
    ["Breaks", `${base} (<< ${SPLIT_DEB_VERSION})`],
    ["Replaces", `${base} (<< ${SPLIT_DEB_VERSION})`],
  ]
}

export const BASE_RPM_REQUIRES: readonly string[] = [
  `glibc >= ${BASE_GLIBC_FLOOR}`,
  "dbus-libs",
  "bubblewrap",
  "ca-certificates",
  "p11-kit-trust",
]

export const RPM_SCRIPTLETS = ["pre", "preun", "post", "postun"] as const
export type RpmScriptletName = (typeof RPM_SCRIPTLETS)[number]
export type DebScriptFile = readonly [string, string]
export type RpmScriptFile = readonly [RpmScriptletName, string]

export const DEB_SCRIPTS = ["preinst", "prerm", "postinst", "postrm"] as const
export const BASE_DEB_SCRIPTS: readonly DebScriptFile[] = DEB_SCRIPTS.map((name) => [name, `deb/${name}`])
export const BASE_RPM_SCRIPTS: readonly RpmScriptFile[] = [
  ["pre", "rpm/pre.sh"],
  ["preun", "rpm/preun.sh"],
  ["post", "rpm/post.sh"],
  ["postun", "rpm/postun.sh"],
]

export type MachineService = {
  readonly name: string
  readonly binary: string
  readonly unit: string
}

export type BaseBinaries = {
  readonly engine: string
  readonly tui: string
  readonly netproxy: string
  readonly logdir: string
  readonly selinuxModule: string
  readonly machineServices?: readonly MachineService[]
}

export type PayloadFile = {
  readonly source: string
  readonly target: string
  readonly mode: number
  readonly stampRelease?: boolean
  readonly formats?: readonly PackageFormat[]
}

export const LOGDIR_HELPER = "/usr/libexec/ellmgate/ellmgate-logdir"
export const LOGDIR_HELPER_MODE = 0o4755
export const SELINUX_MODULE = "/usr/share/selinux/packages/ellmgate_logdir.pp"
export const SETUID_FILES: readonly string[] = [LOGDIR_HELPER]

export function payloadFor(payload: readonly PayloadFile[], format: PackageFormat): readonly PayloadFile[] {
  return payload.filter((file) => file.formats?.includes(format) ?? true)
}

export type MetainfoRelease = {
  readonly version: string
  readonly date: string
  readonly type: "stable" | "development"
}

const EXECUTABLE = 0o755
const DATA = 0o644
export const DIRECTORY_MODE = 0o755

const TAURI_ICONS: readonly (readonly [string, string])[] = [
  ["32x32.png", "32x32"],
  ["64x64.png", "64x64"],
  ["128x128.png", "128x128"],
  ["128x128@2x.png", "256x256"],
  ["icon.png", "512x512"],
]

export const SMALL_ICON_SIZES = [16, 48] as const
export const SCALABLE_ICON_SOURCE = "assets/brand/ellmgate-app-icon-logo.svg"

function tauriDir(repoRoot: string): string {
  return path.join(repoRoot, "packages/desktop/src-tauri")
}

function licenceFiles(name: string, repoRoot: string): readonly PayloadFile[] {
  const doc = `/usr/share/doc/${name}`
  return [
    { source: path.join(repoRoot, "licence.md"), target: `${doc}/licence.md`, mode: DATA },
    { source: path.join(repoRoot, "THIRD_PARTY_LICENSES"), target: `${doc}/THIRD_PARTY_LICENSES`, mode: DATA },
    {
      source: path.join(tauriDir(repoRoot), "THIRD_PARTY_NOTICES.txt"),
      target: `${doc}/THIRD_PARTY_NOTICES.txt`,
      mode: DATA,
    },
  ]
}

export function machineServicePayload(services: readonly MachineService[]): readonly PayloadFile[] {
  return services.flatMap((service) => {
    if (!MACHINE_SERVICE_NAME.test(service.name)) {
      throw new Error(`machine service ${service.name} must be named ellmgate-<name>`)
    }
    return [
      { source: service.binary, target: `${MACHINE_SERVICE_DIRECTORY}/${service.name}`, mode: EXECUTABLE },
      { source: service.unit, target: `${SYSTEMD_UNIT_DIRECTORY}/${service.name}.service`, mode: DATA },
    ]
  })
}

export function basePayload(binaries: BaseBinaries, repoRoot: string): readonly PayloadFile[] {
  return [
    ...machineServicePayload(binaries.machineServices ?? []),
    { source: binaries.engine, target: "/usr/bin/ellmgate-engine", mode: EXECUTABLE },
    { source: binaries.tui, target: "/usr/bin/ellmgate-tui", mode: EXECUTABLE },
    { source: binaries.netproxy, target: "/usr/bin/ellmgate-netproxy", mode: EXECUTABLE },
    { source: binaries.logdir, target: LOGDIR_HELPER, mode: LOGDIR_HELPER_MODE },
    { source: binaries.selinuxModule, target: SELINUX_MODULE, mode: DATA, formats: ["rpm"] },
    {
      source: path.join(repoRoot, "packaging/mdm/common/ellmgate-enrollment-policy.sh"),
      target: "/usr/lib/ellmgate/ellmgate-enrollment-policy",
      mode: EXECUTABLE,
    },
    {
      source: path.join(repoRoot, "packaging/mdm/common/ellmgate-log-folder.sh"),
      target: "/usr/lib/ellmgate/ellmgate-log-folder",
      mode: EXECUTABLE,
    },
    {
      source: path.join(repoRoot, "packaging/linux/tmpfiles/ellmgate.conf"),
      target: "/usr/lib/tmpfiles.d/ellmgate.conf",
      mode: DATA,
    },
    {
      source: path.join(repoRoot, "packaging/linux/apparmor/ellmgate"),
      target: APPARMOR_PROFILE_SOURCE,
      mode: DATA,
    },
    ...licenceFiles(PACKAGES.base.name, repoRoot),
  ]
}

export function desktopPayload(desktop: string, repoRoot: string): readonly PayloadFile[] {
  const tauri = tauriDir(repoRoot)
  const small = SMALL_ICON_SIZES.map((size) => ({
    source: path.join(repoRoot, `packaging/linux/icons/${size}x${size}.png`),
    target: `/usr/share/icons/hicolor/${size}x${size}/apps/${ICON_NAME}.png`,
    mode: DATA,
  }))
  const tauriIcons = TAURI_ICONS.map(([file, size]) => ({
    source: path.join(tauri, "icons/prod", file),
    target: `/usr/share/icons/hicolor/${size}/apps/${ICON_NAME}.png`,
    mode: DATA,
  }))
  const scalable = {
    source: path.join(repoRoot, SCALABLE_ICON_SOURCE),
    target: `/usr/share/icons/hicolor/scalable/apps/${ICON_NAME}.svg`,
    mode: DATA,
  }
  return [
    { source: desktop, target: "/usr/bin/ellmgate", mode: EXECUTABLE },
    {
      source: path.join(repoRoot, "packaging/linux/Ellmgate.desktop"),
      target: "/usr/share/applications/Ellmgate.desktop",
      mode: DATA,
    },
    {
      source: path.join(tauri, "linux/ellmgate.metainfo.xml"),
      target: "/usr/share/metainfo/ai.vindcom.ellmgate.metainfo.xml",
      mode: DATA,
      stampRelease: true,
    },
    ...small,
    ...tauriIcons,
    scalable,
    ...licenceFiles(PACKAGES.desktop.name, repoRoot),
  ]
}

const RELEASE_VERSION = /^[0-9A-Za-z.+~-]+$/
const RELEASE_DATE = /^\d{4}-\d{2}-\d{2}$/

export function metainfoRelease(version: string, buildTime: Date): MetainfoRelease {
  return {
    version,
    date: buildTime.toISOString().slice(0, 10),
    type: version.includes("-") ? "development" : "stable",
  }
}

export function renderMetainfo(template: string, release: MetainfoRelease): string {
  if (!RELEASE_VERSION.test(release.version)) throw new Error(`release version ${release.version} is not valid`)
  if (!RELEASE_DATE.test(release.date)) throw new Error(`release date ${release.date} is not YYYY-MM-DD`)
  if (template.includes("<releases")) throw new Error("the AppStream template must not list releases itself")
  const closing = template.lastIndexOf("</component>")
  if (closing < 0 || template.indexOf("</component>") !== closing) {
    throw new Error("the AppStream template must have exactly one </component>")
  }
  const releases = [
    "  <releases>",
    "    " + startTag("release", { version: release.version, date: release.date, type: release.type }, "/>"),
    "  </releases>",
    "",
  ].join("\n")
  return `${template.slice(0, closing)}${releases}${template.slice(closing)}`
}

export function ownedDirectories(name: string, payload: readonly PayloadFile[]): readonly string[] {
  const owned = new Set(["/usr/lib/ellmgate", "/usr/libexec/ellmgate", `/usr/share/doc/${name}`])
  return payload
    .map((file) => path.posix.dirname(file.target))
    .filter((directory, index, all) => owned.has(directory) && all.indexOf(directory) === index)
}

export function machineUnitNames(services: readonly MachineService[]): readonly string[] {
  return services.map((service) => {
    if (!MACHINE_SERVICE_NAME.test(service.name)) {
      throw new Error(`machine service ${service.name} must be named ellmgate-<name>`)
    }
    return `${service.name}.service`
  })
}

export function renderMachineServices(helpers: string, units: readonly string[]): string {
  for (const unit of units) {
    if (!unit.endsWith(".service") || !MACHINE_SERVICE_NAME.test(unit.slice(0, -".service".length))) {
      throw new Error(`machine service unit ${unit} must be named ellmgate-<name>.service`)
    }
  }
  return helpers.replace(MACHINE_UNITS_MARKER, () => units.join(" "))
}

export function renderScript(
  template: string,
  stopEngines: string,
  machineServices = "",
  machineUnits: readonly string[] = [],
): string {
  const services = renderMachineServices(machineServices, machineUnits)
  return template
    .replace(STOP_ENGINES_MARKER, () => stopEngines.trimEnd())
    .replace(MACHINE_SERVICES_MARKER, () => services.trimEnd())
}

export type DebControl = {
  readonly identity: PackageIdentity
  readonly version: string
  readonly architecture: string
  readonly installedSizeKiB: number
  readonly fields: readonly DebField[]
}

export function debControl(control: DebControl): string {
  return [
    `Package: ${control.identity.name}`,
    `Version: ${control.version}`,
    `Architecture: ${control.architecture}`,
    `Maintainer: ${MAINTAINER}`,
    `Installed-Size: ${control.installedSizeKiB}`,
    ...control.fields.map(([field, value]) => `${field}: ${value}`),
    "Section: devel",
    "Priority: optional",
    `Homepage: ${HOMEPAGE}`,
    `Description: ${control.identity.summary}`,
    ` ${control.identity.description}`,
    "",
  ].join("\n")
}

export type RpmScriptlet = readonly [RpmScriptletName, string]

export type RpmSpec = {
  readonly identity: PackageIdentity
  readonly version: string
  readonly release: string
  readonly architecture: string
  readonly requires: readonly string[]
  readonly payload: readonly PayloadFile[]
  readonly scriptlets: readonly RpmScriptlet[]
}

function octal(mode: number): string {
  return mode.toString(8).padStart(4, "0")
}

function rpmFileLine(file: PayloadFile): string {
  return `%attr(${octal(file.mode)},root,root) ${file.target}`
}

function rpmDirectoryLine(directory: string): string {
  return `%attr(${octal(DIRECTORY_MODE)},root,root) %dir ${directory}`
}

export function rpmSpec(spec: RpmSpec): string {
  const payload = payloadFor(spec.payload, "rpm")
  return [
    "%global debug_package %{nil}",
    "%global __os_install_post %{nil}",
    "%global _build_id_links none",
    `Name: ${spec.identity.name}`,
    `Version: ${spec.version}`,
    `Release: ${spec.release}`,
    `Summary: ${spec.identity.summary}`,
    `License: ${LICENCE}`,
    `URL: ${HOMEPAGE}`,
    `Vendor: ${VENDOR}`,
    `Packager: ${MAINTAINER}`,
    `BuildArch: ${spec.architecture}`,
    "AutoReqProv: no",
    ...spec.requires.map((name) => `Requires: ${name}`),
    "",
    "%description",
    spec.identity.description,
    "",
    "%install",
    "cp -a %{ellmgate_stage}/. %{buildroot}/",
    "",
    ...spec.scriptlets.flatMap(([name, body]) => [`%${name}`, body.trimEnd(), ""]),
    "%files",
    `%defattr(-,root,root,${octal(DIRECTORY_MODE)})`,
    ...ownedDirectories(spec.identity.name, payload).map(rpmDirectoryLine),
    ...payload.map(rpmFileLine),
    "",
  ].join("\n")
}
