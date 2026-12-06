import type { Artefact, Override } from "./config"
import { type Component, componentKey } from "./component"
import {
  bodyKey,
  type LicenceFile,
  licenceFilesIn,
  licenceIds,
  noticeFilesIn,
  splitCopyright,
  type TemplateReader,
} from "./licence-files"

export type VendoredSection = { readonly id: string; readonly title: string; readonly text: string }

type Member = { readonly label: string; readonly copyrights: readonly string[] }
type Group = { readonly body: string; readonly members: readonly Member[] }

export type RenderInput = {
  readonly artefact: Artefact
  readonly components: readonly Component[]
  readonly vendored: readonly VendoredSection[]
  readonly overrides: Readonly<Record<string, Override>>
  readonly templates: TemplateReader
  readonly licences: readonly string[]
}

const RULE = "=".repeat(80)
const THIN = "-".repeat(80)

export function wrap(text: string, width = 80): string[] {
  return text.split(/\s+/).reduce<string[]>((lines, word) => {
    const last = lines.at(-1)
    if (last === undefined) return [word]
    if (`${last} ${word}`.length > width) return [...lines, word]
    return [...lines.slice(0, -1), `${last} ${word}`]
  }, [])
}

export function label(component: Component): string {
  return `${component.name} ${component.version}`
}

function templateTexts(component: Component, ids: readonly string[], templates: TemplateReader): LicenceFile[] {
  const missing = ids.filter((id) => templates(id) === undefined)
  if (missing.length > 0) {
    throw new Error(`${componentKey(component)} has no licence file and no template for: ${missing.join(", ")}`)
  }
  return ids.map((id) => ({ name: id, text: templates(id) ?? "" }))
}

export function componentLicence(
  component: Component,
  overrides: Readonly<Record<string, Override>>,
  templates: TemplateReader,
): { licence: string; texts: LicenceFile[] } {
  const override = overrides[componentKey(component)]
  if (override !== undefined && override.texts.length > 0) {
    return { licence: override.licence, texts: templateTexts(component, override.texts, templates) }
  }
  const licence = override?.licence ?? component.licence
  const files = licenceFilesIn(component.dir, component.licenceFile)
  if (files.length > 0) return { licence, texts: files }
  if (licence === "UNKNOWN" || licence === "SEE LICENSE FILE") {
    throw new Error(`${componentKey(component)} declares no licence and ships no licence file; add an override`)
  }
  return { licence, texts: templateTexts(component, licenceIds(licence), templates) }
}

type GroupItem = { readonly body: string; readonly member: Member }

export function buildGroups(items: readonly GroupItem[]): Group[] {
  const byKey = new Map<string, { body: string; members: Member[] }>()
  for (const item of items) {
    const key = bodyKey(item.body)
    const existing = byKey.get(key)
    if (existing === undefined) byKey.set(key, { body: item.body, members: [item.member] })
    else existing.members.push(item.member)
  }
  return [...byKey.values()].map((group) => ({ body: group.body, members: [...group.members] }))
}

function textItems(entries: readonly { component: Component; texts: readonly LicenceFile[] }[]): GroupItem[] {
  return entries.flatMap((entry) =>
    entry.texts.map((text) => {
      const split = splitCopyright(text.text)
      return { body: split.body, member: { label: label(entry.component), copyrights: split.copyrights } }
    }),
  )
}

function noticeItems(entries: readonly { component: Component; notices: readonly LicenceFile[] }[]): GroupItem[] {
  return entries.flatMap((entry) =>
    entry.notices.map((notice) => ({ body: notice.text, member: { label: label(entry.component), copyrights: [] } })),
  )
}

function heading(title: string): string[] {
  return [RULE, title, RULE, ""]
}

function memberLines(member: Member): string[] {
  const unique = [...new Set(member.copyrights)]
  return [`  ${member.label}`, ...unique.map((line) => `      ${line}`)]
}

function renderGroups(prefix: string, groups: readonly Group[]): string[] {
  return groups.flatMap((group, index) => [
    THIN,
    `${prefix} ${index + 1}, used by:`,
    ...group.members.flatMap(memberLines),
    THIN,
    "",
    group.body,
    "",
  ])
}

function componentLine(component: Component, licence: string): string {
  const parts = [label(component), licence, component.repository].filter((part) => part !== "")
  return `  ${parts.join("  |  ")}`
}

export function renderArtefact(input: RenderInput): string {
  const resolved = input.components.map((component) => ({
    component,
    ...componentLicence(component, input.overrides, input.templates),
    notices: noticeFilesIn(component.dir),
  }))
  const crates = resolved.filter((entry) => entry.component.ecosystem === "crate")
  const npm = resolved.filter((entry) => entry.component.ecosystem === "npm")
  const notices = buildGroups(noticeItems(resolved))
  const texts = buildGroups(textItems(resolved))
  const title = `Third-party notices: ${input.artefact.title}`
  const lines = [
    title,
    "=".repeat(title.length),
    "",
    ...wrap(input.artefact.description),
    "",
    ...wrap(
      `Ellmgate itself is licensed under the terms in ${input.licences.join(" and ")}. The third-party components and material below keep their own licences, reproduced in full in section 4. This file is generated by \`bun scripts/third-party-notices.ts\` from the Cargo and Bun lockfiles; do not edit it by hand.`,
    ),
    "",
    ...heading(`1. Components (${resolved.length})`),
    ...(resolved.length === 0 ? ["None.", ""] : []),
    ...(crates.length > 0
      ? [`Rust crates (${crates.length}):`, ...crates.map((e) => componentLine(e.component, e.licence)), ""]
      : []),
    ...(npm.length > 0
      ? [`npm packages (${npm.length}):`, ...npm.map((e) => componentLine(e.component, e.licence)), ""]
      : []),
    ...heading("2. Vendored material"),
    ...(input.vendored.length === 0
      ? ["None.", ""]
      : input.vendored.flatMap((section) => [THIN, section.title, THIN, "", section.text, ""])),
    ...heading("3. NOTICE files"),
    ...(notices.length === 0 ? ["None.", ""] : renderGroups("NOTICE", notices)),
    ...heading("4. Licence texts"),
    ...(texts.length === 0 ? ["None."] : renderGroups("Licence text", texts)),
  ]
  return `${lines.join("\n").replace(/\n+$/, "")}\n`
}

export function renderRepositoryNotice(
  vendored: readonly VendoredSection[],
  artefacts: readonly { title: string; output: string }[],
): string {
  const lines = [
    "Third-Party Software Licences",
    "=============================",
    "",
    "This file lists third-party material that is copied into the Ellmgate source",
    "tree, with the licence under which each item is used. It is generated by",
    "`bun scripts/third-party-notices.ts` from release/notices/; do not edit it by",
    "hand.",
    "",
    "Dependencies fetched by Cargo and Bun at build time are not stored in this",
    "repository. Each shipped artefact carries its own generated notice file with",
    "the full list of the crates and npm packages it contains and their licence",
    "texts:",
    "",
    ...artefacts.map((artefact) => `  ${artefact.output}  (${artefact.title})`),
    "",
    ...vendored.flatMap((section) => ["", RULE, section.title, RULE, "", section.text, ""]),
  ]
  return `${lines.join("\n").replace(/\n+$/, "")}\n`
}
