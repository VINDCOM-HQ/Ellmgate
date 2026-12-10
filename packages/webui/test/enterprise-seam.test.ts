import { readdirSync, readFileSync } from "node:fs"
import { join, relative, sep } from "node:path"
import { describe, expect, it } from "bun:test"

const SRC_DIR = join(import.meta.dir, "../src")
const APP_SHELL_FILES = [
  "app.tsx",
  "components/app-sidebar.tsx",
  "hooks/use-composer-catalogue.ts",
  "hooks/use-prompt-send.ts",
  "hooks/use-session-list.ts",
  "hooks/use-sidebar-layout.ts",
]
const appSource = APP_SHELL_FILES.map((file) => readFileSync(join(SRC_DIR, file), "utf8")).join("\n")
const entrySource = readFileSync(join(SRC_DIR, "entry.tsx"), "utf8")
const loaderSource = readFileSync(join(SRC_DIR, "utils/enterprise-loader.ts"), "utf8")
const editions = JSON.parse(readFileSync(join(import.meta.dir, "../../../editions.json"), "utf8")) as {
  enterprise: Array<{ npm: string | null; webui?: boolean }>
}
const WEBUI_EXTENSION_PACKAGE = editions.enterprise.find((entry) => entry.webui === true)?.npm ?? ""

const ENTERPRISE_ONLY = [/hive.?mind/i, /memory-consent/i, /wiki/i]

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) return walk(full)
    return /\.(ts|tsx|css)$/.test(entry.name) ? [full] : []
  })
}

function enterpriseOnlyMentions(): string[] {
  return walk(SRC_DIR).flatMap((file) => {
    const source = readFileSync(file, "utf8")
    const name = relative(SRC_DIR, file).split(sep).join("/")
    return ENTERPRISE_ONLY.filter((pattern) => pattern.test(source)).map((pattern) => `${name} ${pattern}`)
  })
}

describe("the Community WebUI carries no Enterprise-only behaviour", () => {
  it("names no Enterprise-only, memory consent or Wiki behaviour anywhere in its source", () => {
    expect(enterpriseOnlyMentions()).toEqual([])
  })

  it("registers no Enterprise route of its own", () => {
    expect(entrySource).not.toContain('path="/wiki')
    expect(entrySource).toContain("extensionState.extension()?.routes ?? []")
  })
})

describe("the WebUI Enterprise seam", () => {
  it("renders at once and adds the optional extension whenever its import settles", () => {
    expect(entrySource).toContain("renderWebui(root, createWebuiExtensionState(loadWebuiEnterpriseExtension))")
    expect(entrySource).not.toMatch(/await\s+loadWebuiEnterpriseExtension|loadWebuiEnterpriseExtension\([^)]/)
    expect(entrySource).not.toContain("TIMEOUT_MS")
  })

  it("holds a deep link to an unknown route in a loading state until the extension settles", () => {
    expect(entrySource).toContain('<Route path="*pending"')
    expect(entrySource).toContain("<Show when={props.settled()} fallback={<RoutePendingStatus />}>")
  })

  it("imports the Enterprise package only from the loader", () => {
    expect(WEBUI_EXTENSION_PACKAGE.length).toBeGreaterThan(0)
    expect(loaderSource).toContain(`import("${WEBUI_EXTENSION_PACKAGE}")`)
    const importers = walk(SRC_DIR).filter(
      (file) => !file.endsWith(".d.ts") && readFileSync(file, "utf8").includes(`"${WEBUI_EXTENSION_PACKAGE}"`),
    )
    expect(importers.map((file) => relative(SRC_DIR, file).split(sep).join("/"))).toEqual([
      "utils/enterprise-loader.ts",
    ])
  })

  it("renders only generic slots that stay empty without the extension", () => {
    expect(appSource).toContain("options.extension()?.sidebarLinks ?? []")
    expect(appSource).toContain("options.extension()?.toolPreferences(enterpriseHost) ?? {}")
    expect(appSource).toContain("mergeToolPreferences(")
    expect(appSource).toContain("renderExtensionSection={")
    expect(appSource).toContain("extensionIndicator() ? <Dynamic component={extensionIndicator()}")
  })
})
