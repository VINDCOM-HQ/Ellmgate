import path from "node:path"
import { z } from "zod"

export const NOTICES_CONFIG_FILE = "release/notices/artefacts.json"
export const ENTERPRISE_NOTICES_FILE = "release/notices/artefacts.ee.json"
export const EDITIONS_FILE = "editions.json"
export const VENDORED_DIR = "release/notices/vendored"
export const LICENCE_TEXTS_DIR = "release/notices/licence-texts"

const RelativePath = z
  .string()
  .min(1)
  .refine((value) => !path.isAbsolute(value) && !value.split(/[\\/]/).includes(".."), "must be a repo-relative path")

export const RustSource = z.object({
  kind: z.literal("rust"),
  manifest: RelativePath,
  package: z.string().min(1),
  targets: z.array(z.string().min(1)).min(1),
})
export type RustSource = z.infer<typeof RustSource>

export const JsSource = z.object({
  kind: z.literal("js"),
  lockRoot: z.string().min(1),
  workspace: z.string(),
  dependencies: z.boolean().default(true),
  bundledDev: z.array(z.string().min(1)).default([]),
  only: z.array(z.string().min(1)).default([]),
  shallow: z.array(z.string().min(1)).default([]),
})
export type JsSource = z.infer<typeof JsSource>

export const Source = z.discriminatedUnion("kind", [RustSource, JsSource])
export type Source = z.infer<typeof Source>

export const Artefact = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/),
  title: z.string().min(1),
  output: RelativePath,
  description: z.string().min(1),
  sources: z.array(Source),
  vendored: z.array(z.string().min(1)).default([]),
})
export type Artefact = z.infer<typeof Artefact>

export const VendoredEntry = z.object({
  title: z.string().min(1),
  paths: z.array(RelativePath).min(1),
})
export type VendoredEntry = z.infer<typeof VendoredEntry>

export const Override = z.object({
  licence: z.string().min(1),
  texts: z.array(z.string().min(1)).default([]),
  reason: z.string().min(1),
})
export type Override = z.infer<typeof Override>

const VendoredId = z.string().regex(/^[a-z0-9-]+$/)

export const NoticesConfig = z.object({
  repository: z.object({ output: RelativePath, vendored: z.array(z.string().min(1)) }),
  vendored: z.record(VendoredId, VendoredEntry),
  overrides: z.record(z.string(), Override).default({}),
  artefacts: z.array(Artefact).min(1),
})
export type NoticesConfig = z.infer<typeof NoticesConfig>

export const EnterpriseNoticesConfig = z
  .object({
    licence: RelativePath,
    vendored: z.record(VendoredId, VendoredEntry).default({}),
    artefacts: z.array(Artefact).min(1),
  })
  .strict()
export type EnterpriseNoticesConfig = z.infer<typeof EnterpriseNoticesConfig>

export type VendoredCatalogue = Readonly<Record<string, { readonly entry: VendoredEntry; readonly dir: string }>>

function catalogue(vendored: Readonly<Record<string, VendoredEntry>>, dir: string): VendoredCatalogue {
  return Object.fromEntries(Object.entries(vendored).map(([id, entry]) => [id, { entry, dir }]))
}

export function communityCatalogue(config: NoticesConfig): VendoredCatalogue {
  return catalogue(config.vendored, VENDORED_DIR)
}

const Editions = z.object({ enterpriseRoot: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/) })

function describeIssues(file: string, issues: readonly { path: readonly PropertyKey[]; message: string }[]): Error {
  const details = issues.map((issue) => `${issue.path.map(String).join(".")}: ${issue.message}`)
  return new Error(`${file} is invalid: ${details.join("; ")}`)
}

export async function readEnterpriseRoot(root: string): Promise<string | undefined> {
  const file = Bun.file(path.join(root, EDITIONS_FILE))
  if (!(await file.exists())) return undefined
  const parsed = Editions.safeParse(await file.json())
  if (!parsed.success) throw describeIssues(EDITIONS_FILE, parsed.error.issues)
  return parsed.data.enterpriseRoot
}

function enterpriseProblems(
  artefact: Artefact,
  enterpriseRoot: string,
  community: NoticesConfig,
  enterpriseVendored: Readonly<Record<string, VendoredEntry>>,
): string[] {
  const outside = artefact.output.startsWith(`${enterpriseRoot}/`)
    ? []
    : [`${artefact.id} writes ${artefact.output}, outside ${enterpriseRoot}/`]
  const taken = community.artefacts.some((entry) => entry.id === artefact.id)
    ? [`${artefact.id} is already a Community artefact id`]
    : []
  const unknown = artefact.vendored
    .filter((id) => !(id in community.vendored) && !(id in enterpriseVendored))
    .map((id) => `${artefact.id} names unknown vendored entry ${id}`)
  return [...outside, ...taken, ...unknown]
}

function enterpriseVendoredProblems(
  vendored: Readonly<Record<string, VendoredEntry>>,
  enterpriseRoot: string,
  community: NoticesConfig,
): string[] {
  return Object.entries(vendored).flatMap(([id, entry]) => [
    ...(id in community.vendored ? [`${id} is already a Community vendored entry`] : []),
    ...entry.paths
      .filter((relative) => !relative.startsWith(`${enterpriseRoot}/`))
      .map((relative) => `vendored entry ${id} names ${relative}, outside ${enterpriseRoot}/`),
  ])
}

export const COMMUNITY_LICENCE = "licence.md"

export type EnterpriseArtefacts = {
  readonly licence: string
  readonly artefacts: readonly Artefact[]
  readonly vendored: VendoredCatalogue
}

async function licenceProblems(root: string, licence: string, enterpriseRoot: string): Promise<string[]> {
  if (!licence.startsWith(`${enterpriseRoot}/`)) return [`licence ${licence} is outside ${enterpriseRoot}/`]
  return (await Bun.file(path.join(root, licence)).exists()) ? [] : [`licence ${licence} does not exist`]
}

export async function readEnterpriseArtefacts(
  root: string,
  community: NoticesConfig,
): Promise<EnterpriseArtefacts | undefined> {
  const enterpriseRoot = await readEnterpriseRoot(root)
  if (enterpriseRoot === undefined) return undefined
  const relative = `${enterpriseRoot}/${ENTERPRISE_NOTICES_FILE}`
  const file = Bun.file(path.join(root, relative))
  if (!(await file.exists())) return undefined
  const parsed = EnterpriseNoticesConfig.safeParse(await file.json())
  if (!parsed.success) throw describeIssues(relative, parsed.error.issues)
  const problems = [
    ...(await licenceProblems(root, parsed.data.licence, enterpriseRoot)),
    ...enterpriseVendoredProblems(parsed.data.vendored, enterpriseRoot, community),
    ...parsed.data.artefacts.flatMap((artefact) =>
      enterpriseProblems(artefact, enterpriseRoot, community, parsed.data.vendored),
    ),
  ]
  if (problems.length > 0) throw new Error(`${relative} is invalid: ${problems.join("; ")}`)
  return {
    licence: parsed.data.licence,
    artefacts: parsed.data.artefacts,
    vendored: catalogue(parsed.data.vendored, `${enterpriseRoot}/${VENDORED_DIR}`),
  }
}

export async function readNoticesConfig(root: string): Promise<NoticesConfig> {
  const file = Bun.file(path.join(root, NOTICES_CONFIG_FILE))
  if (!(await file.exists())) throw new Error(`${NOTICES_CONFIG_FILE} is missing`)
  const parsed = NoticesConfig.safeParse(await file.json())
  if (!parsed.success) throw describeIssues(NOTICES_CONFIG_FILE, parsed.error.issues)
  const unknown = [
    ...parsed.data.repository.vendored,
    ...parsed.data.artefacts.flatMap((artefact) => artefact.vendored),
  ].filter((id) => !(id in parsed.data.vendored))
  if (unknown.length > 0)
    throw new Error(`${NOTICES_CONFIG_FILE} names unknown vendored entries: ${unknown.join(", ")}`)
  return parsed.data
}
