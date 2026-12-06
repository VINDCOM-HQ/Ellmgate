import { describe, expect, it } from "bun:test"
import { join } from "node:path"
import { z } from "zod"
import { isExcluded, loadEditions } from "./editions"

const REPO_ROOT = join(import.meta.dir, "..", "..")
const WORKFLOW = ".github/workflows/community-images.yml"
const IMAGE_PIN = /^[a-z0-9./-]+:v\d+\.\d+\.\d+@sha256:[0-9a-f]{64}$/

const StepSchema = z.object({
  name: z.string().optional(),
  id: z.string().optional(),
  if: z.string().optional(),
  uses: z.string().optional(),
  run: z.string().optional(),
  env: z.record(z.string(), z.string()).optional(),
  with: z.record(z.string(), z.unknown()).optional(),
})
const JobSchema = z.object({
  if: z.string().optional(),
  needs: z.union([z.string(), z.array(z.string())]).optional(),
  environment: z.string().optional(),
  outputs: z.record(z.string(), z.string()).optional(),
  steps: z.array(StepSchema).optional(),
})
const WorkflowSchema = z.object({
  on: z
    .object({
      workflow_dispatch: z.object({
        inputs: z
          .object({
            push: z.object({ type: z.literal("boolean"), default: z.boolean() }),
            image: z.object({ options: z.array(z.string()) }),
            tag: z.object({ type: z.literal("string") }),
          })
          .strict(),
      }),
      workflow_call: z.object({
        inputs: z.object({
          push: z.object({ type: z.literal("boolean"), default: z.literal(false) }),
          image: z.object({ type: z.literal("string"), default: z.literal("all") }),
          tag: z.object({ type: z.literal("string") }),
          latest: z.object({ type: z.literal("boolean"), default: z.literal(false) }),
          "source-artifact": z.object({ type: z.literal("string"), default: z.literal("") }),
        }),
        outputs: z.record(z.string(), z.object({ value: z.string() })),
      }),
    })
    .strict(),
  concurrency: z.object({ group: z.string(), "cancel-in-progress": z.boolean() }),
  env: z.object({ IMAGE_NAMESPACE: z.string(), GRYPE_IMAGE: z.string(), CRANE_IMAGE: z.string() }),
  jobs: z.record(z.string(), JobSchema),
})

type Workflow = z.infer<typeof WorkflowSchema>
type Step = z.infer<typeof StepSchema>

async function workflow(): Promise<{ readonly text: string; readonly parsed: Workflow }> {
  const text = await Bun.file(join(REPO_ROOT, WORKFLOW)).text()
  return { text, parsed: WorkflowSchema.parse(Bun.YAML.parse(text)) }
}

function steps(parsed: Workflow, job: string): readonly Step[] {
  return parsed.jobs[job]?.steps ?? []
}

function step(parsed: Workflow, job: string, name: string): Step {
  const found = steps(parsed, job).find((entry) => entry.name?.startsWith(name))
  if (!found) throw new Error(`${job} has no step starting with ${name}`)
  return found
}

function indexOf(parsed: Workflow, job: string, name: string): number {
  return steps(parsed, job).findIndex((entry) => entry.name?.startsWith(name))
}

describe("Community image workflow", () => {
  it("runs only when started by hand or called by the public release, and pushes only when asked", async () => {
    const { parsed } = await workflow()
    expect(Object.keys(parsed.on)).toEqual(["workflow_dispatch", "workflow_call"])
    expect(parsed.on.workflow_call.inputs.push.default).toBe(false)
    expect(parsed.on.workflow_dispatch.inputs.push.default).toBe(false)
    expect(parsed.jobs.publish?.if).toBe(
      "inputs.push && github.ref == 'refs/heads/main' && github.repository == 'VINDCOM-HQ/ellmgate'",
    )
    expect(parsed.jobs.publish?.environment).toBe("community-images")
  })

  it("reports the digest of each pushed image to its caller", async () => {
    const { parsed } = await workflow()
    expect(parsed.on.workflow_call.outputs).toEqual({
      tag: { value: "${{ jobs.build.outputs.tag }}" },
      "admin-console-digest": { value: "${{ jobs.digests.outputs.admin-console }}" },
      "gateway-digest": { value: "${{ jobs.digests.outputs.gateway }}" },
      "webui-digest": { value: "${{ jobs.digests.outputs.webui }}" },
    })
    expect(parsed.jobs.digests?.if).toBe(parsed.jobs.publish?.if)
    expect(parsed.jobs.digests?.environment).toBeUndefined()
  })

  it("runs in the public repository, and elsewhere only to build and scan an exported Community tree", async () => {
    const { parsed } = await workflow()
    expect(parsed.jobs.select?.if).toBe(
      "github.repository == 'VINDCOM-HQ/ellmgate' || (inputs.source-artifact != '' && !inputs.push)",
    )
  })

  it("pushes and keeps archives for a push only from the public repository", async () => {
    const { parsed } = await workflow()
    const publicMain = "inputs.push && github.ref == 'refs/heads/main' && github.repository == 'VINDCOM-HQ/ellmgate'"
    expect(parsed.jobs.publish?.if).toBe(publicMain)
    expect(parsed.jobs.digests?.if).toBe(publicMain)
    expect(step(parsed, "build", "Keep the scanned archive").if).toBe(publicMain)
  })

  it("builds from the exported Community tree when given one, and from the checkout otherwise", async () => {
    const { parsed } = await workflow()
    const checkout = steps(parsed, "build").find((entry) => entry.uses?.startsWith("actions/checkout@"))
    expect(checkout?.if).toBe("inputs.source-artifact == ''")
    const collect = step(parsed, "build", "Collect the exported Community tree")
    expect(collect.if).toBe("inputs.source-artifact != ''")
    expect(collect.with?.name).toBe("${{ inputs.source-artifact }}")
    const source = step(parsed, "build", "Choose the build source")
    expect(source.run).toContain('tar -xzf "${RUNNER_TEMP}/community-archive/community.tar.gz" -C "${ROOT}"')
    expect(source.run).toContain('ROOT="${GITHUB_WORKSPACE}"')
    const build = step(parsed, "build", "Build the image once")
    expect(build.with?.context).toBe("${{ steps.source.outputs.root }}")
    expect(step(parsed, "build", "Determine image identity").run).toContain(
      'echo "dockerfile=${SOURCE_ROOT}/packages/${NAME}/Dockerfile"',
    )
    expect(indexOf(parsed, "build", "Choose the build source")).toBeLessThan(
      indexOf(parsed, "build", "Determine image identity"),
    )
  })

  it("builds the three Community images into the public -community repositories only", async () => {
    const { text, parsed } = await workflow()
    expect(parsed.on.workflow_dispatch.inputs.image.options).toEqual(["all", "admin-console", "gateway", "webui"])
    expect(parsed.env.IMAGE_NAMESPACE).toBe("vindcomofficial")
    const targets = [...text.matchAll(/\$\{IMAGE_NAMESPACE\}\/ellmgate-\$\{NAME\}([a-z-]*)/g)].map((match) => match[1])
    expect(targets.length).toBeGreaterThan(0)
    expect(new Set(targets)).toEqual(new Set(["-community"]))
    expect(text).not.toContain("-enterprise")
    expect(text).toContain("secrets.DOCKERHUB_COMMUNITY_TOKEN")
    expect(text).not.toContain("secrets.DOCKERHUB_TOKEN")
  })

  it("builds each image once, as an OCI archive with SBOM and provenance, and never rebuilds it to push", async () => {
    const { parsed } = await workflow()
    const builds = Object.entries(parsed.jobs).flatMap(([id, job]) =>
      (job.steps ?? [])
        .filter((entry) => entry.uses?.startsWith("docker/build-push-action@"))
        .map((entry) => ({ id, entry })),
    )
    expect(builds.map(({ id }) => id)).toEqual(["build"])
    const build = builds[0]?.entry
    expect(build?.with?.push).toBe(false)
    expect(build?.with?.load).toBeUndefined()
    expect(build?.with?.outputs).toBe("type=oci,dest=${{ runner.temp }}/oci/image.oci.tar")
    expect(build?.with?.sbom).toBe(true)
    expect(build?.with?.provenance).toBe("mode=max")
  })

  it("scans the archived image, then keeps exactly that archive and its digest for the push", async () => {
    const { parsed } = await workflow()
    const unpack = step(parsed, "build", "Unpack the archive")
    expect(unpack.run).toContain('echo "digest=${DIGEST}" >> "$GITHUB_OUTPUT"')
    expect(unpack.run).toContain('select(.platform.os == "linux" and .platform.architecture == "amd64")')
    const scan = step(parsed, "build", "Scan the archived image")
    expect(scan.run).toContain("oci-dir:/oci/scan")
    expect(scan.run).toContain("--fail-on high")
    const keep = step(parsed, "build", "Keep the scanned archive")
    expect(keep.with?.name).toBe("community-image-oci-${{ matrix.name }}")
    expect(String(keep.with?.path)).toContain("image.oci.tar")
    expect(String(keep.with?.path)).toContain("image.digest")
    expect(indexOf(parsed, "build", "Scan the archived image")).toBeLessThan(
      indexOf(parsed, "build", "Keep the scanned archive"),
    )
  })

  it("pushes the scanned archive with a digest-pinned crane and requires the registry digest to equal the scanned one", async () => {
    const { parsed } = await workflow()
    expect(parsed.env.CRANE_IMAGE).toMatch(IMAGE_PIN)
    expect(parsed.env.CRANE_IMAGE.startsWith("gcr.io/go-containerregistry/crane:")).toBe(true)
    expect(parsed.env.GRYPE_IMAGE).toMatch(IMAGE_PIN)
    expect(step(parsed, "publish", "Collect the scanned archive").with?.name).toBe(
      "community-image-oci-${{ matrix.name }}",
    )
    expect(step(parsed, "publish", "Check the archive is the image that was scanned").run).toContain(
      '[ "${DIGEST}" != "${SCANNED}" ]',
    )
    const push = step(parsed, "publish", "Push the scanned archive unchanged")
    expect(push.env?.SCANNED).toBe("${{ steps.archive.outputs.digest }}")
    expect(push.run).toContain('"${CRANE_IMAGE}" push /oci "docker.io/${IMAGE}:${TAG}"')
    expect(push.run).toContain('if [ "${PUSHED}" != "${SCANNED}" ] || [ "${REMOTE}" != "${SCANNED}" ]; then')
    expect(steps(parsed, "publish").some((entry) => entry.uses?.startsWith("actions/checkout@"))).toBe(false)
  })

  it("refuses to replace an existing tag before it pushes", async () => {
    const { parsed } = await workflow()
    const refuse = step(parsed, "publish", "Refuse to replace an existing tag")
    expect(refuse.run).toContain('docker buildx imagetools inspect "docker.io/${IMAGE}:${TAG}"')
    expect(refuse.run).toContain("already exists; image tags are never moved")
    expect(refuse.run).toContain("could not tell whether")
    expect(indexOf(parsed, "publish", "Refuse to replace")).toBeLessThan(indexOf(parsed, "publish", "Push the scanned"))
  })

  it("moves latest only when the public release asks for it with a stable version equal to the tag", async () => {
    const { parsed } = await workflow()
    expect(Object.keys(parsed.on.workflow_dispatch.inputs)).not.toContain("latest")
    const identity = step(parsed, "build", "Determine image identity")
    expect(identity.env?.WANT_LATEST).toBe("${{ inputs.latest == true }}")
    expect(identity.run).toContain('if [[ "${VERSION}" == *-* ]] || [ "${TAG}" != "${VERSION}" ]; then')
    const resolve = step(parsed, "publish", "Resolve the push identity")
    expect(resolve.env?.WANT_LATEST).toBe("${{ inputs.latest == true && needs.build.outputs.latest == 'true' }}")
    expect(resolve.run).toContain("^[0-9]+\\.[0-9]+\\.[0-9]+$")
    const latest = step(parsed, "publish", "Point latest at a stable release")
    expect(latest.if).toBe("steps.identity.outputs.latest == 'true'")
    expect(latest.run).toContain('tag "docker.io/${IMAGE}@${DIGEST}" latest')
  })

  it("stamps the product version from release/version.json into each image", async () => {
    const { parsed } = await workflow()
    expect(step(parsed, "build", "Determine image identity").run).toContain(
      "VERSION=$(jq -r '.product' \"${SOURCE_ROOT}/release/version.json\")",
    )
    const build = step(parsed, "build", "Build the image once")
    expect(String(build.with?.["build-args"])).toContain("ELLMGATE_VERSION=${{ steps.tag.outputs.version }}")
    expect(String(build.with?.labels)).toContain("org.opencontainers.image.version=${{ steps.tag.outputs.version }}")
    for (const name of ["admin-console", "gateway", "webui"]) {
      const dockerfile = await Bun.file(join(REPO_ROOT, "packages", name, "Dockerfile")).text()
      expect({ name, arg: dockerfile.includes("ARG ELLMGATE_VERSION") }).toEqual({ name, arg: true })
      expect(dockerfile).toContain('LABEL org.opencontainers.image.version="${ELLMGATE_VERSION}"')
    }
  })

  it("exports each pushed image's SPDX SBOM as a release bundle", async () => {
    const { parsed } = await workflow()
    const sbom = step(parsed, "publish", "Export the image SBOM")
    expect(sbom.run).toContain("--format '{{json .SBOM}}'")
    expect(sbom.run).toContain("ellmgate-${NAME}-community-${TAG}.spdx.json")
    expect(step(parsed, "publish", "Keep the image SBOM").with?.name).toBe(
      "ellmgate-image-${{ matrix.name }}-release-${{ github.sha }}",
    )
  })

  it("keeps a manual dispatch out of the public release's concurrency group", async () => {
    const { parsed } = await workflow()
    expect(parsed.concurrency).toEqual({
      group: "community-images-${{ github.ref }}-${{ inputs.latest && 'release' || 'manual' }}",
      "cancel-in-progress": false,
    })
  })

  it("pins every action by commit", async () => {
    const { parsed } = await workflow()
    const uses = Object.values(parsed.jobs).flatMap((job) =>
      (job.steps ?? []).flatMap((entry) => (entry.uses ? [entry.uses] : [])),
    )
    expect(uses.length).toBeGreaterThan(0)
    expect(uses.filter((ref) => !/@[0-9a-f]{40}$/.test(ref))).toEqual([])
  })

  it("ships in the Community tree", () => {
    expect(isExcluded(WORKFLOW, loadEditions(REPO_ROOT).excludePaths)).toBe(false)
  })
})
