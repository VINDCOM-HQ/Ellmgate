import path from "node:path"
import { z } from "zod"
import { ProductVersion } from "@vindcom/platform-core/version/product-version"

export const REPO_ROOT = path.resolve(import.meta.dir, "../../..")
export const VERSION_FILE = "release/version.json"
export const MANIFESTS_FILE = "release/manifests.json"
export const EDITIONS_FILE = "editions.json"
export const ENTERPRISE_MANIFESTS_FILE = "release/manifests.ee.json"

const EditionsRoot = z.object({ enterpriseRoot: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/) })

async function readJson(root: string, relative: string): Promise<unknown> {
  const file = Bun.file(path.join(root, relative))
  if (!(await file.exists())) throw new Error(`${relative} is missing`)
  return file.json()
}

function describeIssues(relative: string, error: { issues: readonly { path: PropertyKey[]; message: string }[] }) {
  const details = error.issues.map((issue) => `${issue.path.map(String).join(".") || "(root)"}: ${issue.message}`)
  return new Error(`${relative} is invalid: ${details.join("; ")}`)
}

export async function readVersionFile(root: string = REPO_ROOT): Promise<ProductVersion.File> {
  const parsed = ProductVersion.File.safeParse(await readJson(root, VERSION_FILE))
  if (!parsed.success) throw describeIssues(VERSION_FILE, parsed.error)
  return parsed.data
}

async function readManifests(root: string, relative: string): Promise<ProductVersion.Manifests> {
  const parsed = ProductVersion.Manifests.safeParse(await readJson(root, relative))
  if (!parsed.success) throw describeIssues(relative, parsed.error)
  return parsed.data
}

export async function enterpriseManifestsPath(root: string = REPO_ROOT): Promise<string | undefined> {
  const editions = Bun.file(path.join(root, EDITIONS_FILE))
  if (!(await editions.exists())) return undefined
  const parsed = EditionsRoot.safeParse(await editions.json())
  if (!parsed.success) throw describeIssues(EDITIONS_FILE, parsed.error)
  const relative = `${parsed.data.enterpriseRoot}/${ENTERPRISE_MANIFESTS_FILE}`
  return (await Bun.file(path.join(root, relative)).exists()) ? relative : undefined
}

export async function readManifestList(root: string = REPO_ROOT): Promise<ProductVersion.Manifests> {
  const community = await readManifests(root, MANIFESTS_FILE)
  const enterprise = await enterpriseManifestsPath(root)
  if (enterprise === undefined) return community
  const extra = await readManifests(root, enterprise)
  const merged = ProductVersion.Manifests.safeParse({ manifests: [...community.manifests, ...extra.manifests] })
  if (!merged.success) throw describeIssues(`${MANIFESTS_FILE} with ${enterprise}`, merged.error)
  return merged.data
}
