import z from "zod"

export namespace ProductVersion {
  export const MAX_LENGTH = 64
  export const CHANNELS = ["dev", "beta", "stable"] as const
  export const TAG_PREFIX = "ellmgate-v"
  export const UNRELEASED = "0.0.0"

  const NUMBER = "(?:0|[1-9][0-9]*)"
  const PRE_IDENTIFIER = "(?:0|[1-9][0-9]*|[0-9]*[A-Za-z-][0-9A-Za-z-]*)"
  const BUILD_IDENTIFIER = "[0-9A-Za-z-]+"
  const CORE = `${NUMBER}\\.${NUMBER}\\.${NUMBER}`
  const PRE = `(?:-${PRE_IDENTIFIER}(?:\\.${PRE_IDENTIFIER})*)?`
  const BUILD = `(?:\\+${BUILD_IDENTIFIER}(?:\\.${BUILD_IDENTIFIER})*)?`

  export const SEMVER = new RegExp(`^${CORE}${PRE}${BUILD}$`)
  export const RELEASE_LINE = new RegExp(`^${CORE}$`)

  export const Version = z.string().max(MAX_LENGTH).regex(SEMVER, "must be a SemVer 2.0.0 version")
  export type Version = z.infer<typeof Version>

  export const Channel = z.enum(CHANNELS)
  export type Channel = z.infer<typeof Channel>

  const Positive = z.number().int().min(1).max(0xffffffff)

  export const File = z
    .strictObject({
      product: z.string().regex(RELEASE_LINE, "must be MAJOR.MINOR.PATCH"),
      channel: Channel,
      api: z.strictObject({ version: Positive, revision: Positive }),
      clientApi: z.strictObject({ min: Positive, max: Positive }),
      provisioningFormat: Positive,
    })
    .refine((file) => file.clientApi.min <= file.clientApi.max, {
      message: "clientApi.min must not be greater than clientApi.max",
      path: ["clientApi"],
    })
  export type File = z.infer<typeof File>

  export const Manifest = z.strictObject({
    path: z
      .string()
      .min(1)
      .regex(/^(?!\/)(?!.*\.\.)[0-9A-Za-z@._/-]+\/package\.json$/, "must be a repo-relative package.json path"),
    artefact: z.string().min(1).max(120),
  })
  export type Manifest = z.infer<typeof Manifest>

  export const Manifests = z
    .strictObject({ manifests: z.array(Manifest).min(1) })
    .refine((list) => new Set(list.manifests.map((entry) => entry.path)).size === list.manifests.length, {
      message: "manifest paths must be unique",
      path: ["manifests"],
    })
  export type Manifests = z.infer<typeof Manifests>

  type Identifier = number | string

  type Parsed = {
    readonly core: readonly [number, number, number]
    readonly pre: readonly Identifier[]
  }

  function identifier(part: string): Identifier {
    return /^[0-9]+$/.test(part) ? Number(part) : part
  }

  export function parse(text: string): Parsed {
    const version = Version.parse(text)
    const withoutBuild = version.split("+")[0] ?? version
    const dash = withoutBuild.indexOf("-")
    const core = dash === -1 ? withoutBuild : withoutBuild.slice(0, dash)
    const pre =
      dash === -1
        ? []
        : withoutBuild
            .slice(dash + 1)
            .split(".")
            .map(identifier)
    const [major = 0, minor = 0, patch = 0] = core.split(".").map(Number)
    return { core: [major, minor, patch], pre }
  }

  function compareIdentifiers(left: Identifier, right: Identifier): number {
    if (typeof left === "number" && typeof right === "number") return Math.sign(left - right)
    if (typeof left === "number") return -1
    if (typeof right === "number") return 1
    return left < right ? -1 : left > right ? 1 : 0
  }

  function comparePre(left: readonly Identifier[], right: readonly Identifier[]): number {
    if (left.length === 0 || right.length === 0) return Math.sign(right.length - left.length)
    const length = Math.min(left.length, right.length)
    const differing = Array.from({ length }, (_, index) => index).find(
      (index) => compareIdentifiers(left[index] ?? "", right[index] ?? "") !== 0,
    )
    if (differing === undefined) return Math.sign(left.length - right.length)
    return compareIdentifiers(left[differing] ?? "", right[differing] ?? "")
  }

  export function compare(left: string, right: string): number {
    const a = parse(left)
    const b = parse(right)
    const core = a.core.map((part, index) => Math.sign(part - (b.core[index] ?? 0))).find((sign) => sign !== 0)
    return core ?? comparePre(a.pre, b.pre)
  }

  export function tag(version: string): string {
    return `${TAG_PREFIX}${Version.parse(version)}`
  }

  export function versionFromTag(tagName: string): string | undefined {
    if (!tagName.startsWith(TAG_PREFIX)) return undefined
    const parsed = Version.safeParse(tagName.slice(TAG_PREFIX.length))
    return parsed.success ? parsed.data : undefined
  }
}
