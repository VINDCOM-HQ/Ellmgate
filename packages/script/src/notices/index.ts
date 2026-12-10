import { existsSync, readFileSync } from "node:fs"
import path from "node:path"
import { cargoMetadataLoader, collectRust, type CargoMetadata, type MetadataLoader } from "./cargo"
import {
  type Artefact,
  COMMUNITY_LICENCE,
  communityCatalogue,
  type EnterpriseArtefacts,
  LICENCE_TEXTS_DIR,
  readEnterpriseArtefacts,
  readEnterpriseRoot,
  readNoticesConfig,
  type VendoredCatalogue,
} from "./config"
import { type Component, uniqueComponents } from "./component"
import { collectJs } from "./js"
import { normaliseText, templateReader } from "./licence-files"
import { renderArtefact, renderRepositoryNotice, type VendoredSection } from "./render"

export { communityCatalogue, readEnterpriseArtefacts, readNoticesConfig, NOTICES_CONFIG_FILE } from "./config"

export type NoticeOutput = { readonly path: string; readonly content: string }

function cachedLoader(load: MetadataLoader): MetadataLoader {
  const cache = new Map<string, Promise<CargoMetadata>>()
  return (manifest, target) => {
    const key = `${manifest}\u0000${target}`
    const hit = cache.get(key)
    if (hit !== undefined) return hit
    const pending = load(manifest, target)
    cache.set(key, pending)
    return pending
  }
}

function missingPaths(root: string, paths: readonly string[]): string[] {
  return paths.filter((relative) => !existsSync(path.join(root, relative)))
}

export function vendoredSections(
  root: string,
  catalogue: VendoredCatalogue,
  ids: readonly string[],
): VendoredSection[] {
  return ids.map((id) => {
    const found = catalogue[id]
    if (found === undefined) throw new Error(`unknown vendored entry ${id}`)
    const { entry, dir } = found
    const missing = missingPaths(root, entry.paths)
    if (missing.length > 0) throw new Error(`vendored entry ${id} names paths that do not exist: ${missing.join(", ")}`)
    const file = path.join(root, dir, `${id}.txt`)
    if (!existsSync(file)) throw new Error(`${dir}/${id}.txt is missing`)
    const paths = entry.paths.map((relative) => `  ${relative}`)
    const text = ["Files:", ...paths, "", normaliseText(readFileSync(file, "utf8"))].join("\n")
    return { id, title: entry.title, text }
  })
}

async function artefactComponents(
  root: string,
  artefact: Artefact,
  load: MetadataLoader,
  excluded: readonly string[],
): Promise<Component[]> {
  const perSource = await Promise.all(
    artefact.sources.map((source) =>
      source.kind === "rust"
        ? collectRust(source, load)
        : collectJs(source, { root, excludedWorkspacePrefixes: excluded }),
    ),
  )
  return uniqueComponents(perSource.flat())
}

type Planned = {
  readonly artefact: Artefact
  readonly excluded: readonly string[]
  readonly licences: readonly string[]
  readonly vendored: VendoredCatalogue
}

function enterprisePlan(enterprise: EnterpriseArtefacts | undefined, community: VendoredCatalogue): Planned[] {
  if (enterprise === undefined) return []
  return enterprise.artefacts.map((artefact) => ({
    artefact,
    excluded: [],
    licences: [COMMUNITY_LICENCE, enterprise.licence],
    vendored: { ...community, ...enterprise.vendored },
  }))
}

export type GenerateOptions = { readonly load?: MetadataLoader; readonly only?: readonly string[] }

export async function generateNotices(root: string, options: GenerateOptions = {}): Promise<NoticeOutput[]> {
  const config = await readNoticesConfig(root)
  const enterprise = await readEnterpriseArtefacts(root, config)
  const enterpriseRoot = await readEnterpriseRoot(root)
  const load = cachedLoader(options.load ?? cargoMetadataLoader(root))
  const templates = templateReader(path.join(root, LICENCE_TEXTS_DIR))
  const community = communityCatalogue(config)
  const planned = [
    ...config.artefacts.map((artefact) => ({
      artefact,
      excluded: enterpriseRoot === undefined ? [] : [enterpriseRoot],
      licences: [COMMUNITY_LICENCE],
      vendored: community,
    })),
    ...enterprisePlan(enterprise, community),
  ]
  const selected = planned.filter(({ artefact }) => options.only === undefined || options.only.includes(artefact.id))
  const artefactOutputs = await Promise.all(
    selected.map(async ({ artefact, excluded, licences, vendored }) => ({
      path: artefact.output,
      content: renderArtefact({
        artefact,
        components: await artefactComponents(root, artefact, load, excluded),
        vendored: vendoredSections(root, vendored, artefact.vendored),
        overrides: config.overrides,
        templates,
        licences,
      }),
    })),
  )
  const repository = {
    path: config.repository.output,
    content: renderRepositoryNotice(vendoredSections(root, community, config.repository.vendored), config.artefacts),
  }
  return options.only === undefined ? [repository, ...artefactOutputs] : artefactOutputs
}

export function staleOutputs(root: string, outputs: readonly NoticeOutput[]): string[] {
  return outputs
    .filter((output) => {
      const file = path.join(root, output.path)
      return !existsSync(file) || readFileSync(file, "utf8").replace(/\r\n/g, "\n") !== output.content
    })
    .map((output) => output.path)
}
