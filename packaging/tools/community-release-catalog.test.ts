import { describe, expect, it } from "bun:test"
import { generateKeyPairSync } from "node:crypto"
import { join } from "node:path"
import { createScratchDir, removeScratchDir } from "../../packages/platform-core/src/testing/scratch-dir"
import {
  parseReleaseCatalogKeys,
  verifyReleaseCatalog,
} from "../../packages/admin-console/src/lib/server/release-catalog-signature"
import { communityReleasePackageLinks } from "../../packages/admin-console/src/lib/server/release-package-links"
import { publishCommunityReleaseCatalog } from "./community-release-catalog"

const version = "1.2.3"
const now = new Date("2026-12-11T12:00:00Z")
const digests = {
  "admin-console": "sha256:" + "a".repeat(64),
  gateway: "sha256:" + "b".repeat(64),
  "web-ui": "sha256:" + "c".repeat(64),
}
const key = generateKeyPairSync("ec", { namedCurve: "P-256" })
const publicKeys = JSON.stringify({ keys: [{ ...key.publicKey.export({ format: "jwk" }), kid: "fixture" }] })
const privateKey = key.privateKey.export({ format: "pem", type: "pkcs8" }).toString()
const assets = [
  "Ellmgate-1.2.3-windows-x64.msi",
  "ellmgate_1.2.3_amd64.deb",
  "ellmgate-1.2.3.x86_64.rpm",
  "ellmgate-desktop_1.2.3_amd64.deb",
  "ellmgate-1.2.3.vsix",
  "Ellmgate-1.2.3-macos.pkg",
]

describe("Community catalogue publication", () => {
  it("publishes artefact and image digests that the deployed Console verifier accepts", async () => {
    const scratch = await createScratchDir("community-release-catalog")
    try {
      await Promise.all(assets.map((file) => Bun.write(join(scratch.path, file), file)))
      const path = await publishCommunityReleaseCatalog({
        assets: scratch.path,
        version,
        revision: 7,
        now,
        publicKeys,
        privateKey,
        imageDigests: digests,
      })
      const text = (await Bun.file(path).text()).trim()
      const keys = parseReleaseCatalogKeys(publicKeys)
      if (!keys) throw new Error("Missing fixture key")
      const options = { edition: "community", channel: "stable", keys, now } as const
      const found = verifyReleaseCatalog(text, options)
      expect(path).toBe(join(scratch.path, "ellmgate-release-catalog.jws"))
      expect(found?.catalog.revision).toBe(7)
      expect(found?.catalog.artifacts.map(({ component, target }) => [component, target])).toEqual([
        ["admin-console", "oci"],
        ["gateway", "oci"],
        ["web-ui", "oci"],
        ["os-package", "windows-x64"],
        ["os-package", "linux-x64"],
        ["os-package", "linux-x64"],
        ["os-package", "linux-x64"],
        ["vscode", "vsix"],
        ["os-package", "macos-universal"],
      ])
      for (const entry of found?.catalog.artifacts.slice(0, 3) ?? []) {
        expect(entry.digest).toBe(digests[entry.component as keyof typeof digests])
      }
      expect(found?.catalog.artifacts[3]?.digest).toBe(
        "sha256:" + new Bun.CryptoHasher("sha256").update(assets[0]!).digest("hex"),
      )
      if (!found) throw new Error("Expected a verified catalogue")
      const packages = communityReleasePackageLinks(found.catalog)
      expect(packages.map(({ fileName }) => fileName)).toEqual(assets)
      for (const pkg of packages) {
        expect(pkg.href).toBe("https://github.com/VINDCOM-HQ/ellmgate/releases/download/v1.2.3/" + pkg.fileName)
        expect(pkg.digest).toBe("sha256:" + new Bun.CryptoHasher("sha256").update(pkg.fileName).digest("hex"))
      }
      expect(communityReleasePackageLinks(found.catalog, "example/..")).toEqual([])
      expect(communityReleasePackageLinks({ ...found.catalog, edition: "enterprise" })).toEqual([])
      expect(verifyReleaseCatalog(text, { ...options, edition: "enterprise" })).toBeNull()
      expect(verifyReleaseCatalog(text, { ...options, now: new Date("2027-12-11T12:00:00Z") })).toBeNull()
    } finally {
      await removeScratchDir(scratch)
    }
  })

  it("refuses missing assets and signing keys without a matching pin", async () => {
    const scratch = await createScratchDir("community-release-invalid")
    try {
      const input = { assets: scratch.path, version, revision: 7, now, publicKeys, privateKey, imageDigests: digests }
      await expect(publishCommunityReleaseCatalog(input)).rejects.toThrow("Missing release package")
      await Promise.all(assets.map((file) => Bun.write(join(scratch.path, file), file)))
      const different = generateKeyPairSync("ec", { namedCurve: "P-256" })
      const wrongKey = different.privateKey.export({ format: "pem", type: "pkcs8" }).toString()
      await expect(publishCommunityReleaseCatalog({ ...input, privateKey: wrongKey })).rejects.toThrow(
        "match exactly one",
      )
      expect(await Bun.file(join(scratch.path, "ellmgate-release-catalog.jws")).exists()).toBe(false)
    } finally {
      await removeScratchDir(scratch)
    }
  })
})
