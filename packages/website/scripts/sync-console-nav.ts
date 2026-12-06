import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { sectionSubsections, sidebarNav, sidebarPrimarySections } from "../../admin-console/src/lib/sidebar-nav.ts"

const scriptDir = fileURLToPath(new URL(".", import.meta.url))
const outPath = join(scriptDir, "../src/components/console/console-nav.ts")

const sections = sidebarPrimarySections.map((section) => ({
  key: section.key,
  label: section.label,
  subsections: (sectionSubsections[section.key] ?? []).map((sub) => ({ key: sub.key, label: sub.label })),
}))

const items = sidebarNav.map((item) => ({
  href: item.href,
  label: item.label,
  icon: item.icon,
  section: item.section ?? "overview",
  subsection: item.subsection ?? null,
  hideUnlessLicensed: item.hideUnlessLicensed ?? null,
}))

const typeDeclarations = [
  "export type ConsoleNavSection = {",
  "  readonly key: string",
  "  readonly label: string | null",
  "  readonly subsections: readonly { readonly key: string; readonly label: string }[]",
  "}",
  "",
  "export type ConsoleNavItem = {",
  "  readonly href: string",
  "  readonly label: string",
  "  readonly icon: string",
  "  readonly section: string",
  "  readonly subsection: string | null",
  "  readonly hideUnlessLicensed: string | null",
  "}",
].join("\n")

const contents = `${typeDeclarations}

export const consoleNavSections: readonly ConsoleNavSection[] = ${JSON.stringify(sections, null, 2)}

export const consoleNavItems: readonly ConsoleNavItem[] = ${JSON.stringify(items, null, 2)}
`

writeFileSync(outPath, contents)
process.stdout.write(`Wrote ${sections.length} sections and ${items.length} items to ${outPath}\n`)
