import { $ } from "bun"
import { ProductVersion } from "@vindcom/platform-core/version/product-version"
import { readVersionFile, REPO_ROOT } from "./release-files"
import { chooseReleaseVersion } from "./release-version"
import { assertPinnedBun } from "./toolchain"

export const RELEASE_MAINTAINERS: readonly string[] = Object.freeze(["actions-user", "ellmgate", "ellmgate-agent[bot]"])

export type ReleaseContext = {
  readonly channel: ProductVersion.Channel
  readonly preview: boolean
  readonly version: string
  readonly tag: string
  readonly publish: boolean
}

export type ReleaseInputs = {
  readonly version?: string
  readonly publish: boolean
}

export function releaseInputsFrom(env: NodeJS.ProcessEnv): ReleaseInputs {
  return { version: env.ELLMGATE_VERSION, publish: Boolean(env.ELLMGATE_RELEASE) }
}

export function productTagsFrom(output: string): string[] {
  return output
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.startsWith(ProductVersion.TAG_PREFIX))
}

export async function productTags(root: string = REPO_ROOT): Promise<string[]> {
  const output = await $`git tag --list ${`${ProductVersion.TAG_PREFIX}*`}`.cwd(root).quiet().text()
  return productTagsFrom(output)
}

export async function loadReleaseContext(env: NodeJS.ProcessEnv = process.env): Promise<ReleaseContext> {
  await assertPinnedBun()
  const inputs = releaseInputsFrom(env)
  const file = await readVersionFile()
  const version = chooseReleaseVersion({ file, override: inputs.version, tags: await productTags(), at: new Date() })
  const context: ReleaseContext = {
    channel: file.channel,
    preview: file.channel !== "stable",
    version,
    tag: ProductVersion.tag(version),
    publish: inputs.publish,
  }
  process.stdout.write(`Release context: ${context.tag} (${context.preview ? "preview" : "stable"}, ${file.channel})\n`)
  return context
}
