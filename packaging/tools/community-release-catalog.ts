import { createPrivateKey, createPublicKey, sign } from "node:crypto"
import { join } from "node:path"
import {
  parseReleaseCatalogKeys,
  verifyReleaseCatalog,
} from "../../packages/admin-console/src/lib/server/release-catalog-signature"
import { ProductVersion } from "../../packages/platform-core/src/version/product-version"
import { ReleaseCatalog } from "../../packages/platform-core/src/version/release-catalog"
import { sha256Of } from "./run"
import { ArtefactName } from "./versions"

const LIFETIME_SECONDS = 90 * 24 * 60 * 60
const COMPONENTS = ["admin-console", "gateway", "web-ui"] as const
const ASSET_NAME = "ellmgate-release-catalog.jws"
type ServerComponent = (typeof COMPONENTS)[number]

type PublishInput = {
  assets: string
  version: string
  revision: number
  now: Date
  imageDigests: Record<ServerComponent, string | undefined>
  privateKey: string | undefined
  publicKeys: string | undefined
}

function signingContext(privateKeyInput: string | undefined, publicKeysInput: string | undefined) {
  const publicKeys = parseReleaseCatalogKeys(publicKeysInput)
  if (!privateKeyInput || !publicKeys) throw new Error("Configure the Community catalogue signing key and public JWKS")
  const privateKey = createPrivateKey(privateKeyInput)
  const jwk = createPublicKey(privateKey).export({ format: "jwk" })
  const pins = publicKeys.keys.filter((key) => key.crv === jwk.crv && key.x === jwk.x && key.y === jwk.y)
  const [pin] = pins
  if (pins.length !== 1 || !pin)
    throw new Error("The signing key must match exactly one Community catalogue public key")
  return { privateKey, publicKeys, pin }
}

export async function publishCommunityReleaseCatalog(input: PublishInput): Promise<string> {
  if (!ProductVersion.RELEASE_LINE.test(input.version))
    throw new Error("The Community catalogue requires a stable version")
  const { assets, version } = input
  const packages = [
    {
      artifactId: "windows-x64",
      component: "os-package",
      target: "windows-x64",
      file: ArtefactName.msi(version, "x64"),
    },
    {
      artifactId: "linux-x64",
      component: "os-package",
      target: "linux-x64",
      file: ArtefactName.deb("ellmgate", version, "x64"),
    },
    {
      artifactId: "linux-x64-rpm",
      component: "os-package",
      target: "linux-x64",
      file: ArtefactName.rpm("ellmgate", version, "x64"),
    },
    {
      artifactId: "linux-desktop-x64",
      component: "os-package",
      target: "linux-x64",
      file: ArtefactName.deb("ellmgate-desktop", version, "x64"),
    },
    { artifactId: "vscode", component: "vscode", target: "vsix", file: "ellmgate-" + version + ".vsix" },
  ] as const
  const macosPackage = ArtefactName.pkg(version)
  const macos = {
    artifactId: "macos-universal",
    component: "os-package",
    target: "macos-universal",
    file: macosPackage,
  } as const
  const availablePackages = (await Bun.file(join(assets, macosPackage)).exists()) ? [...packages, macos] : packages
  const packageRecords = await Promise.all(
    availablePackages.map(async ({ file, ...artifact }) => {
      const path = join(assets, file)
      if (!(await Bun.file(path).exists()) || !Bun.file(path).size) throw new Error("Missing release package " + file)
      return { ...artifact, version, fileName: file, digest: "sha256:" + (await sha256Of(path)) }
    }),
  )

  const issuedAt = Math.floor(input.now.getTime() / 1000)
  const catalogue = ReleaseCatalog.parse({
    schemaVersion: 1,
    edition: "community",
    channel: "stable",
    revision: input.revision,
    issuedAt,
    componentVersions: { desktop: version, tui: version },
    expiresAt: issuedAt + LIFETIME_SECONDS,
    artifacts: [
      ...COMPONENTS.map((component) => ({
        artifactId: component,
        component,
        target: "oci",
        version,
        digest: input.imageDigests[component],
      })),
      ...packageRecords,
    ],
  })

  const { privateKey, publicKeys, pin } = signingContext(input.privateKey, input.publicKeys)

  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url")
  const header = { alg: "ES256", kid: pin.kid, typ: "application/vnd.ellmgate.community-release-catalog+json" }
  const body = [encode(header), encode(catalogue)].join(".")
  const signature = sign("sha256", Buffer.from(body), { key: privateKey, dsaEncoding: "ieee-p1363" })
  const signed = body + "." + signature.toString("base64url")
  if (!verifyReleaseCatalog(signed, { edition: "community", channel: "stable", keys: publicKeys, now: input.now })) {
    throw new Error("The signed Community release catalogue failed verification")
  }

  const output = join(assets, ASSET_NAME)
  await Bun.write(output, signed + "\n")
  return output
}

if (import.meta.main) {
  const assets = process.argv[2]
  if (assets === "--check-key") {
    signingContext(process.env.RELEASE_CATALOG_PRIVATE_KEY, process.env.UPDATE_CATALOG_PUBLIC_JWKS)
  } else {
    if (!assets) throw new Error("Pass the release assets directory")
    await publishCommunityReleaseCatalog({
      assets,
      version: process.env.RELEASE_VERSION ?? "",
      revision: Number(process.env.GITHUB_RUN_NUMBER),
      now: new Date(),
      imageDigests: {
        "admin-console": process.env.ADMIN_CONSOLE_DIGEST,
        gateway: process.env.GATEWAY_DIGEST,
        "web-ui": process.env.WEBUI_DIGEST,
      },
      publicKeys: process.env.UPDATE_CATALOG_PUBLIC_JWKS,
      privateKey: process.env.RELEASE_CATALOG_PRIVATE_KEY,
    })
  }
}
