import { describe, expect, it } from "bun:test"
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { createScratchDirSync, removeScratchDirSync } from "../packages/platform-core/src/testing/scratch-dir"
import {
  ENTERPRISE_IMAGE_REQUIREMENTS_FILE,
  loadImageRequirements,
  parseEditionFlag,
  parseImageRequirements,
  validateReleaseEnv,
  validateReleaseManifest,
  type EditionImageRequirements,
  type ReleaseManifest,
} from "./release-image-refs"

const digestA = `sha256:${"a".repeat(64)}`
const digestB = `sha256:${"b".repeat(64)}`

function communityManifest(): ReleaseManifest {
  return {
    sourceSha: "0123456789abcdef0123456789abcdef01234567",
    candidateId: "release-0000-00-00-0123456",
    admin: {
      repository: "docker.io/vindcomofficial/ellmgate-admin-console-community",
      tag: "release-0000-00-00-0123456",
      digest: digestA,
      immutableRef: `docker.io/vindcomofficial/ellmgate-admin-console-community@${digestA}`,
    },
    gateway: {
      repository: "docker.io/vindcomofficial/ellmgate-gateway-community",
      tag: "release-0000-00-00-0123456",
      digest: digestB,
      immutableRef: `docker.io/vindcomofficial/ellmgate-gateway-community@${digestB}`,
    },
  }
}

const EXAMPLE_REQUIREMENTS: EditionImageRequirements = {
  manifestImages: ["example-worker"],
  envImageRefs: ["EXAMPLE_WORKER_IMAGE_REF"],
}

const COMMUNITY_ENV = {
  ADMIN_CONSOLE_IMAGE_REF: `docker.io/vindcomofficial/ellmgate-admin-console-community@${digestA}`,
  GATEWAY_IMAGE_REF: `docker.io/vindcomofficial/ellmgate-gateway-community@${digestB}`,
}

const FIXTURE_ENTERPRISE_ROOT = "enterprise-fixture"

const FIXTURE_EDITIONS = {
  schemaVersion: 1,
  enterpriseRoot: FIXTURE_ENTERPRISE_ROOT,
  communityExport: { excludePaths: [FIXTURE_ENTERPRISE_ROOT] },
  enterprise: [],
}

function withRequirementsFile(body: string | null, run: (root: string) => void): void {
  const scratch = createScratchDirSync("release-image-requirements-")
  const root = scratch.path
  try {
    writeFileSync(join(root, "editions.json"), JSON.stringify(FIXTURE_EDITIONS))
    if (body !== null) {
      const path = join(root, FIXTURE_ENTERPRISE_ROOT, ENTERPRISE_IMAGE_REQUIREMENTS_FILE)
      mkdirSync(join(path, ".."), { recursive: true })
      writeFileSync(path, body)
    }
    run(root)
  } finally {
    removeScratchDirSync(scratch)
  }
}

describe("release image refs by edition", () => {
  it("accepts a Community manifest with only the Admin Console and Gateway images", () => {
    expect(validateReleaseManifest(communityManifest(), "community")).toEqual([])
  })

  it("requires every image the edition requirements name", () => {
    expect(validateReleaseManifest(communityManifest(), "enterprise", EXAMPLE_REQUIREMENTS)).toEqual([
      { path: "example-worker", reason: "enterprise_image_required" },
    ])
    const extra = { ...communityManifest(), "example-worker": communityManifest().gateway }
    expect(validateReleaseManifest(extra, "enterprise", EXAMPLE_REQUIREMENTS)).toEqual([])
  })

  it("checks any extra manifest image even when no requirement names it", () => {
    const broken = { ...communityManifest(), "example-worker": { ...communityManifest().gateway, digest: "sha256:x" } }
    expect(validateReleaseManifest(broken, "community").map((failure) => failure.path)).toContain(
      "example-worker.digest",
    )
    expect(validateReleaseManifest({ ...communityManifest(), stray: "value" } as ReleaseManifest, "community")).toEqual(
      [{ path: "stray", reason: "malformed_image" }],
    )
  })

  it("accepts Community env refs and still checks Admin, Gateway and any other image ref present", () => {
    expect(validateReleaseEnv(COMMUNITY_ENV, "community")).toEqual([])
    expect(validateReleaseEnv({ ...COMMUNITY_ENV, GATEWAY_IMAGE_REF: "" }, "community")[0]?.path).toBe(
      "GATEWAY_IMAGE_REF",
    )
    expect(validateReleaseEnv({ ...COMMUNITY_ENV, EXTRA_IMAGE_REF: "repo/img:latest" }, "community")[0]?.path).toBe(
      "EXTRA_IMAGE_REF",
    )
    expect(
      validateReleaseEnv(COMMUNITY_ENV, "enterprise", EXAMPLE_REQUIREMENTS).map((failure) => failure.path),
    ).toEqual(["EXAMPLE_WORKER_IMAGE_REF"])
  })

  it("reads Enterprise requirements from the Enterprise tree and fails closed without them", () => {
    expect(loadImageRequirements("community", "/nonexistent")).toEqual({ manifestImages: [], envImageRefs: [] })
    withRequirementsFile(null, (root) => {
      expect(() => loadImageRequirements("enterprise", root)).toThrow("enterprise_image_requirements_missing")
    })
    withRequirementsFile('{"manifestImages":["Bad Name"],"envImageRefs":[]}', (root) => {
      expect(() => loadImageRequirements("enterprise", root)).toThrow("enterprise_image_requirements_malformed")
    })
    withRequirementsFile(JSON.stringify(EXAMPLE_REQUIREMENTS), (root) => {
      expect(loadImageRequirements("enterprise", root)).toEqual(EXAMPLE_REQUIREMENTS)
    })
  })

  it("parses requirement files strictly", () => {
    expect(parseImageRequirements(EXAMPLE_REQUIREMENTS)).toEqual(EXAMPLE_REQUIREMENTS)
    expect(parseImageRequirements({ ...EXAMPLE_REQUIREMENTS, extra: [] })).toBeNull()
    expect(parseImageRequirements({ manifestImages: [], envImageRefs: ["NOT_A_REF"] })).toBeNull()
    expect(parseImageRequirements(null)).toBeNull()
  })

  it("parses the edition flag and refuses unknown editions", () => {
    expect(parseEditionFlag(["bun", "x", "validate", "f.json"])).toBe("enterprise")
    expect(parseEditionFlag(["bun", "x", "validate", "f.json", "--edition", "community"])).toBe("community")
    expect(parseEditionFlag(["bun", "x", "validate", "f.json", "--edition", "saas"])).toBeNull()
  })
})
