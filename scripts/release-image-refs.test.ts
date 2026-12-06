import { describe, expect, it } from "bun:test"
import {
  parseEditionFlag,
  validateReleaseEnv,
  validateReleaseManifest,
  type ReleaseManifest,
} from "./release-image-refs"

const digestA = `sha256:${"a".repeat(64)}`
const digestB = `sha256:${"b".repeat(64)}`

function communityManifest(): ReleaseManifest {
  return {
    sourceSha: "0123456789abcdef0123456789abcdef01234567",
    candidateId: "release-0000-00-00-0123456",
    admin: {
      repository: "docker.io/vindcomofficial/ellmgate-admin-console",
      tag: "release-0000-00-00-0123456",
      digest: digestA,
      immutableRef: `docker.io/vindcomofficial/ellmgate-admin-console@${digestA}`,
    },
    gateway: {
      repository: "docker.io/vindcomofficial/ellmgate-gateway",
      tag: "release-0000-00-00-0123456",
      digest: digestB,
      immutableRef: `docker.io/vindcomofficial/ellmgate-gateway@${digestB}`,
    },
  }
}

describe("release image refs by edition", () => {
  it("accepts a Community manifest without a HiveMind image", () => {
    expect(validateReleaseManifest(communityManifest(), "community")).toEqual([])
  })

  it("requires the HiveMind image for an Enterprise manifest", () => {
    expect(validateReleaseManifest(communityManifest(), "enterprise")).toEqual([
      { path: "hivemind", reason: "enterprise_image_required" },
    ])
  })

  it("accepts Community env refs without HiveMind and still checks Admin and Gateway", () => {
    const env = {
      ADMIN_CONSOLE_IMAGE_REF: `docker.io/vindcomofficial/ellmgate-admin-console@${digestA}`,
      GATEWAY_IMAGE_REF: `docker.io/vindcomofficial/ellmgate-gateway@${digestB}`,
    }
    expect(validateReleaseEnv(env, "community")).toEqual([])
    expect(validateReleaseEnv({ ...env, GATEWAY_IMAGE_REF: "" }, "community")[0]?.path).toBe("GATEWAY_IMAGE_REF")
    expect(validateReleaseEnv(env, "enterprise").some((failure) => failure.path === "HIVEMIND_COURIER_IMAGE_REF")).toBe(
      true,
    )
  })

  it("parses the edition flag and refuses unknown editions", () => {
    expect(parseEditionFlag(["bun", "x", "validate", "f.json"])).toBe("enterprise")
    expect(parseEditionFlag(["bun", "x", "validate", "f.json", "--edition", "community"])).toBe("community")
    expect(parseEditionFlag(["bun", "x", "validate", "f.json", "--edition", "saas"])).toBeNull()
  })
})
