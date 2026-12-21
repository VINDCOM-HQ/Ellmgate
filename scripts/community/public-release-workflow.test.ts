import { describe, expect, it } from "bun:test"
import { join } from "node:path"
import { z } from "zod"
import { isExcluded, loadEditions } from "./editions"

const REPO_ROOT = join(import.meta.dir, "..", "..")
const WORKFLOW = ".github/workflows/public-release.yml"
const DESKTOP = ".github/workflows/desktop.yml"
const VSCODE = ".github/workflows/vscode-extension.yml"
const IMAGES = ".github/workflows/community-images.yml"
const IMAGE_NAMES = ["admin-console", "gateway", "webui"] as const
const PINNED_ACTION = /^[\w.-]+\/[\w./-]+@[0-9a-f]{40}$/
const LOCAL_ACTION = /^\.\/\.github\/actions\/[\w-]+$/

const PermissionsSchema = z.record(z.string(), z.string())
const StepSchema = z.object({
  name: z.string().optional(),
  id: z.string().optional(),
  if: z.string().optional(),
  uses: z.string().optional(),
  with: z.record(z.string(), z.unknown()).optional(),
  env: z.record(z.string(), z.string()).optional(),
  run: z.string().optional(),
})
const JobSchema = z.object({
  if: z.string().optional(),
  needs: z.union([z.string(), z.array(z.string())]).optional(),
  uses: z.string().optional(),
  with: z.record(z.string(), z.unknown()).optional(),
  secrets: z.unknown().optional(),
  environment: z.string().optional(),
  permissions: PermissionsSchema.optional(),
  outputs: z.record(z.string(), z.string()).optional(),
  steps: z.array(StepSchema).optional(),
})
const CallInputSchema = z.object({
  type: z.string(),
  required: z.boolean().optional(),
  default: z.unknown().optional(),
})
const WorkflowSchema = z.object({
  on: z.record(z.string(), z.unknown()),
  permissions: PermissionsSchema.optional(),
  concurrency: z.object({ group: z.string() }).optional(),
  env: z.record(z.string(), z.string()).optional(),
  jobs: z.record(z.string(), JobSchema),
})
const WorkflowCallSchema = z.object({
  inputs: z.record(z.string(), CallInputSchema),
  outputs: z.record(z.string(), z.object({ value: z.string() })).optional(),
})
const PushSchema = z.object({ branches: z.array(z.string()) }).strict()

type Workflow = z.infer<typeof WorkflowSchema>
type Job = z.infer<typeof JobSchema>

async function load(file: string): Promise<{ readonly text: string; readonly parsed: Workflow }> {
  const text = await Bun.file(join(REPO_ROOT, file)).text()
  return { text, parsed: WorkflowSchema.parse(Bun.YAML.parse(text)) }
}

function job(parsed: Workflow, id: string): Job {
  const found = parsed.jobs[id]
  if (!found) throw new Error(`job ${id} is missing`)
  return found
}

function runText(found: Job): string {
  return (found.steps ?? []).map((step) => step.run ?? "").join("\n")
}

function workflowCall(parsed: Workflow): z.infer<typeof WorkflowCallSchema> {
  return WorkflowCallSchema.parse(parsed.on.workflow_call)
}

describe("Public release workflow", () => {
  it("runs on a push to main and by hand to retry a version without a release", async () => {
    const { parsed } = await load(WORKFLOW)
    expect(Object.keys(parsed.on).sort()).toEqual(["push", "workflow_dispatch"])
    expect(PushSchema.parse(parsed.on.push).branches).toEqual(["main"])
    expect(parsed.concurrency?.group).toBe("public-release")
  })

  it("publishes nothing unless the public repository has switched PUBLIC_RELEASE_ENABLED on", async () => {
    const { parsed } = await load(WORKFLOW)
    expect(job(parsed, "resolve").if).toBe(
      "github.repository == 'VINDCOM-HQ/ellmgate' && vars.PUBLIC_RELEASE_ENABLED == 'true' && github.ref == 'refs/heads/main'",
    )
    for (const [id, found] of Object.entries(parsed.jobs).filter(([id]) => id !== "resolve")) {
      expect({ id, allowed: found.if?.includes("needs.resolve.outputs.publish == 'true'") }).toEqual({ id, allowed: true })
      expect([found.needs ?? []].flat()).toContain("resolve")
    }
  })

  it("publishes only a release/version.json version that has no tag and no release yet", async () => {
    const { parsed } = await load(WORKFLOW)
    const resolve = job(parsed, "resolve")
    const script = runText(resolve)
    expect(script).toContain("jq -r '.product' release/version.json")
    expect(script).toContain('echo "tag=v${VERSION}"')
    expect(script).toContain("git/matching-refs/tags/${TAG}")
    expect(script).toContain("releases?per_page=100")
    expect(script).toContain('echo "publish=false"')
    expect(resolve.outputs?.publish).toBe("${{ steps.absent.outputs.publish }}")
    expect(resolve.steps?.find((step) => step.run === "bun run check:versions")?.if).toBe(
      "steps.absent.outputs.publish == 'true'",
    )
  })

  it("refuses to publish a version without release notes that pass the checker", async () => {
    const { parsed } = await load(WORKFLOW)
    const steps = job(parsed, "resolve").steps ?? []
    const notes = steps.find((step) => step.name === "The version has reviewed release notes")
    expect(notes?.if).toBe("steps.absent.outputs.publish == 'true'")
    expect(notes?.env).toEqual({ VERSION: "${{ steps.version.outputs.version }}" })
    expect(notes?.run).toBe('bun run check:release-notes "${VERSION}"')
    const toolchain = steps.findIndex((step) => step.uses === "./.github/actions/prepare-toolchain")
    expect(steps.indexOf(notes ?? {})).toBeGreaterThan(toolchain)
    const manifest = JSON.parse(await Bun.file(join(REPO_ROOT, "package.json")).text())
    expect(manifest.scripts["check:release-notes"]).toBe("bun script/check-release-notes.ts")
    expect(isExcluded("script/check-release-notes.ts", loadEditions(REPO_ROOT).excludePaths)).toBe(false)
  })

  it("puts the version's notes under What's changed, after the intro and before the files", async () => {
    const { parsed } = await load(WORKFLOW)
    const writer = job(parsed, "release").steps?.find((step) => step.name === "Write the release notes")?.run ?? ""
    expect(writer).toContain('CHANGES="checks/release/notes/${VERSION}.md"')
    expect(writer).toContain('if [ ! -s "${CHANGES}" ]; then')
    expect(writer).toContain(`sed -e 's/\\r$//' -e 's/^### /#### /' "\${CHANGES}"`)
    const intro = writer.indexOf("Ellmgate Community Edition ${VERSION}, built from ${GITHUB_SHA}.")
    const changes = writer.indexOf('echo "### What\'s changed"')
    const body = writer.indexOf('"${CHANGES}"', changes)
    const files = writer.indexOf('echo "### OS packages and VS Code extension"')
    expect(intro).toBeGreaterThan(-1)
    expect([intro < changes, changes < body, body < files, files < writer.indexOf('echo "### Server images"')]).toEqual(
      [true, true, true, true],
    )
    expect(writer.indexOf("::error::release/notes/${VERSION}.md is missing")).toBeLessThan(intro)
  })

  it("refuses a version that is not greater than the highest v* tag, pre-releases below their release", async () => {
    const { parsed } = await load(WORKFLOW)
    const absent = job(parsed, "resolve").steps?.find((step) => step.id === "absent")
    const script = absent?.run ?? ""
    expect(script).toContain("git/matching-refs/tags/v\" --jq '.[].ref'")
    expect(script).toContain("sed 's/-/~/' | sort -V | tail -n 1")
    expect(script).toContain(
      'if [ "${VERSION_KEY}" = "${HIGHEST_KEY}" ] || [ "${NEWEST_KEY}" != "${VERSION_KEY}" ]; then',
    )
    expect(script.indexOf("HIGHEST_KEY=")).toBeGreaterThan(script.indexOf('echo "::notice::${TAG} already has a tag'))
    expect(script.indexOf("HIGHEST_KEY=")).toBeLessThan(script.lastIndexOf('echo "publish=true"'))
  })

  it("creates the tag through the refs API, failing if it exists, and releases only that verified tag", async () => {
    const { parsed } = await load(WORKFLOW)
    const script = runText(job(parsed, "release"))
    expect(script).toContain('gh api --method POST "repos/${GITHUB_REPOSITORY}/git/refs"')
    expect(script).toContain('-f ref="refs/tags/${TAG}" -f sha="${GITHUB_SHA}"')
    expect(script).toContain("--verify-tag")
    expect(script).not.toContain("--target")
    expect(script.indexOf("git/refs")).toBeLessThan(script.indexOf("gh release create"))
  })

  it("publishes only the stable channel, so dev and beta lines never reach the public release", async () => {
    const { parsed } = await load(WORKFLOW)
    const resolve = job(parsed, "resolve")
    const script = runText(resolve)
    expect(script).toContain("jq -r '.channel' release/version.json")
    expect(script).toContain('if [ "${CHANNEL}" != "stable" ]; then')
    const absent = resolve.steps?.find((step) => step.run?.includes('"${CHANNEL}" != "stable"'))
    expect(absent?.run?.indexOf('"${CHANNEL}" != "stable"')).toBeLessThan(
      absent?.run?.indexOf("git/matching-refs") ?? -1,
    )
  })

  it("creates a published release, never a draft, from the release job alone", async () => {
    const { text, parsed } = await load(WORKFLOW)
    const release = job(parsed, "release")
    const script = runText(release)
    expect(script).toContain('gh release create "${TAG}"')
    expect(text).not.toContain("--draft")
    expect(release.needs).toEqual(["resolve", "desktop", "vscode", "images"])
    expect(release.environment).toBe("release-publish")
    expect(release.steps?.find((step) => step.run?.includes("gh release create"))?.env?.GH_TOKEN).toBe(
      "${{ steps.release-app.outputs.token }}",
    )
    const token = release.steps?.find((step) => step.id === "release-app")
    expect(token?.uses).toMatch(/^actions\/create-github-app-token@[0-9a-f]{40}$/)
    expect(token?.with).toEqual({
      "client-id": "${{ vars.RELEASE_APP_CLIENT_ID }}",
      "private-key": "${{ secrets.RELEASE_APP_PRIVATE_KEY }}",
      owner: "VINDCOM-HQ",
      repositories: "ellmgate",
      "permission-contents": "write",
    })
    const names = (release.steps ?? []).map((step) => step.name ?? "")
    expect(names.indexOf(token?.name ?? "")).toBe(names.indexOf("Publish the release") - 1)
  })

  it("writes the tag and release only with the release App token; build calls cannot reach their own release jobs", async () => {
    const { parsed } = await load(WORKFLOW)
    expect(parsed.permissions).toEqual({ contents: "read" })
    const writers = Object.entries(parsed.jobs).filter(([, found]) => found.permissions?.contents === "write")
    expect(writers.filter(([, found]) => found.steps).map(([id]) => id)).toEqual([])
    expect(job(parsed, "release").permissions).toEqual({ contents: "read", "id-token": "write", attestations: "write" })
    const callers = writers.filter(([, found]) => found.uses)
    expect(callers.map(([id, found]) => [id, found.uses, found.with?.release])).toEqual([
      ["desktop", "./.github/workflows/desktop.yml", false],
      ["vscode", "./.github/workflows/vscode-extension.yml", false],
    ])
    expect(job(parsed, "images").permissions).toEqual({ contents: "read", "id-token": "write", attestations: "write" })
    const releaseGates: Record<string, string> = {
      [DESKTOP]: "startsWith(github.ref, 'refs/tags/desktop-v') || inputs.release",
      [VSCODE]: "startsWith(github.ref, 'refs/tags/vscode-v') || inputs.release",
    }
    for (const [file, gate] of Object.entries(releaseGates)) {
      const called = await load(file)
      expect(called.parsed.permissions).toEqual({ contents: "read" })
      const releaseJobs = Object.values(called.parsed.jobs).filter((found) => found.permissions?.contents === "write")
      expect(releaseJobs.length).toBe(1)
      expect(releaseJobs.map((found) => found.if)).toEqual([gate])
      expect(runText(releaseJobs[0] as Job)).toContain("gh release create")
      const others = Object.values(called.parsed.jobs).filter((found) => found.permissions?.contents !== "write")
      expect(others.map((found) => runText(found)).join("\n")).not.toContain("gh release create")
    }
  })

  it("publishes immutable images before the release and moves aliases only after release publication", async () => {
    const { text, parsed } = await load(WORKFLOW)
    const images = job(parsed, "images")
    expect(images.uses).toBe("./.github/workflows/community-images.yml")
    expect(images.with).toEqual({ image: "all", push: true, tag: "${{ needs.resolve.outputs.version }}", latest: false })
    expect(images.needs).toEqual(["resolve", "desktop", "vscode", "catalogue-key"])
    expect(images.secrets).toEqual({
      DOCKERHUB_COMMUNITY_USERNAME: "${{ secrets.DOCKERHUB_COMMUNITY_USERNAME }}",
      DOCKERHUB_COMMUNITY_TOKEN: "${{ secrets.DOCKERHUB_COMMUNITY_TOKEN }}",
    })
    expect(text.match(/secrets\.[A-Z_]+/g)).toEqual([
      "secrets.RELEASE_CATALOG_PRIVATE_KEY",
      "secrets.DOCKERHUB_COMMUNITY_USERNAME",
      "secrets.DOCKERHUB_COMMUNITY_TOKEN",
      "secrets.RELEASE_CATALOG_PRIVATE_KEY",
      "secrets.RELEASE_APP_PRIVATE_KEY",
      "secrets.DOCKERHUB_COMMUNITY_USERNAME",
      "secrets.DOCKERHUB_COMMUNITY_TOKEN",
    ])
    const promotion = job(parsed, "promote-images")
    expect(promotion.needs).toEqual(["resolve", "images", "release"])
    expect(promotion.environment).toBe("community-images")
    expect(promotion.permissions).toEqual({ contents: "read" })
    expect(runText(promotion)).toContain("/releases/latest")
    expect(runText(promotion)).toContain("latest points to")
    const called = await load(IMAGES)
    const loginJobs = Object.entries(called.parsed.jobs).filter(([, found]) =>
      (found.steps ?? []).some((step) => step.uses?.startsWith("docker/login-action@")),
    )
    expect(loginJobs.map(([id, found]) => [id, found.environment])).toEqual([["publish", "community-images"]])
    expect(called.text.match(/secrets\.DOCKERHUB_COMMUNITY_(?:USERNAME|TOKEN)/g)?.length).toBe(4)
  })

  it("links each Docker Hub repository and a digest-pinned pull command in the release notes", async () => {
    const { parsed } = await load(WORKFLOW)
    expect(parsed.env?.IMAGE_NAMESPACE).toBe("vindcomofficial")
    const script = runText(job(parsed, "release"))
    expect(script).toContain('local repo="${IMAGE_NAMESPACE}/ellmgate-${name}-community"')
    expect(script).toContain("(https://hub.docker.com/r/${repo})")
    expect(script).toContain("docker pull docker.io/${repo}@${digest}")
    expect(script).toContain("^sha256:[0-9a-f]{64}$")
    expect(script).toContain("https://docs.ellmgate.ai")
    for (const name of IMAGE_NAMES) expect(script).toMatch(new RegExp(`image_row "[A-Za-z ]+" ${name} "\\$\\{`))
    const called = workflowCall((await load(IMAGES)).parsed)
    for (const name of IMAGE_NAMES) {
      expect(called.outputs?.[`${name}-digest`]?.value).toBe(`\${{ jobs.digests.outputs.${name} }}`)
    }
  })

  it("collects every release bundle by pattern and checks the artefact set before publishing", async () => {
    const { parsed } = await load(WORKFLOW)
    const release = job(parsed, "release")
    const collect = release.steps?.find((step) => step.uses?.startsWith("actions/download-artifact@"))
    expect(collect?.with).toEqual({
      pattern: "ellmgate-*-release-${{ github.sha }}",
      path: "${{ runner.temp }}/assets",
      "merge-multiple": true,
    })
    const script = runText(release)
    expect(script).toContain("for suffix in .msi .deb .rpm .vsix .cdx.json .spdx.json; do")
    expect(script).not.toContain(".pkg")
    expect(script).toContain('"${RUNNER_TEMP}/assets/ellmgate-${NAME}-community-*.spdx.json"')
    expect(runText(job(parsed, "release")).indexOf(".spdx.json")).toBeLessThan(
      script.indexOf("sha256sum -- * > SHA256SUMS"),
    )
    expect(script).toContain("sha256sum -- * > SHA256SUMS")
    expect(script).toContain('sh checks/packaging/linux/check-release-assets.sh "${RUNNER_TEMP}/assets"')
    const checks = release.steps?.find((step) => step.name === "Fetch the release checks")
    expect(checks?.with?.["persist-credentials"]).toBe(false)
    expect(checks?.with?.["sparse-checkout"]).toBe(
      "packaging/linux/check-release-assets.sh\nrelease/notes/${{ needs.resolve.outputs.version }}.md\n",
    )
    expect(runText(job((await load(DESKTOP)).parsed, "supply-chain"))).toContain(
      'echo "name=ellmgate-desktop-release-$GITHUB_SHA"',
    )
    expect(runText(job((await load(VSCODE)).parsed, "package"))).toContain(
      'echo "name=ellmgate-vscode-release-${GITHUB_SHA}"',
    )
  })

  it("calls desktop and the VS Code workflow with the product version and no release of their own", async () => {
    const { parsed } = await load(WORKFLOW)
    for (const id of ["desktop", "vscode"]) {
      expect(job(parsed, id).with).toEqual({ version: "${{ needs.resolve.outputs.version }}", release: false })
    }
    for (const file of [DESKTOP, VSCODE]) {
      const called = (await load(file)).parsed
      const inputs = workflowCall(called).inputs
      expect(inputs.version).toEqual(expect.objectContaining({ type: "string", required: true }))
      expect(inputs.release).toEqual(expect.objectContaining({ type: "boolean", default: false }))
      expect(Object.keys(called.on)).toContain("workflow_dispatch")
    }
  })

  it("signs catalogue metadata in the protected release job before hashing and publishing", async () => {
    const { parsed } = await load(WORKFLOW)
    const release = job(parsed, "release")
    const preflight = job(parsed, "catalogue-key")
    expect(preflight.environment).toBe("release-publish")
    expect(runText(preflight)).toContain("--check-key")
    expect(job(parsed, "images").needs).toContain("catalogue-key")
    expect(job(parsed, "images").if).not.toMatch(/always|cancelled/)
    const step = release.steps?.find((entry) => entry.name === "Sign the Community release catalogue")
    expect(release.environment).toBe("release-publish")
    expect(step?.if).toBeUndefined()
    expect(job(parsed, "catalogue-key").if).toBe("needs.resolve.outputs.publish == 'true'")
    expect(step?.env?.RELEASE_CATALOG_PRIVATE_KEY).toBe("${{ secrets.RELEASE_CATALOG_PRIVATE_KEY }}")
    const script = runText(release)
    const sign = script.indexOf("community-release-catalog.ts")
    expect(sign).toBeGreaterThanOrEqual(0)
    expect(sign).toBeLessThan(script.indexOf("sha256sum -- * > SHA256SUMS"))
    expect((await load(DESKTOP)).text).not.toContain("RELEASE_CATALOG_PRIVATE_KEY")
    expect((await load(DESKTOP)).text).not.toContain("community-updater")
  })

  it("keeps each called workflow in its own concurrency group so it never cancels the caller", async () => {
    const expected: Record<string, string> = {
      [DESKTOP]:
        "desktop-${{ github.ref }}-${{ inputs.version || github.event_name }}-${{ inputs.source-artifact || 'checkout' }}",
      [VSCODE]:
        "vscode-extension-${{ github.ref }}-${{ inputs.version || github.event_name }}-${{ inputs.source-artifact || 'checkout' }}",
      [IMAGES]: "community-images-${{ github.ref }}-${{ inputs.latest && 'release' || 'manual' }}",
    }
    for (const [file, group] of Object.entries(expected)) {
      expect((await load(file)).parsed.concurrency?.group).toBe(group)
    }
  })

  it("never lets a manual run or a push cancel a release build", async () => {
    for (const file of [DESKTOP, VSCODE]) {
      const text = (await load(file)).text
      expect({ file, cancels: text.includes("cancel-in-progress: true") }).toEqual({ file, cancels: false })
      expect(text).toContain(
        "cancel-in-progress: ${{ inputs.version == '' && !inputs.release && !startsWith(github.ref, 'refs/tags/') }}",
      )
    }
  })

  it("builds every release package without the Cargo build cache", async () => {
    const { parsed } = await load(DESKTOP)
    const releaseJobs = Object.entries(parsed.jobs).filter(([, found]) => found.if?.includes("inputs.release"))
    expect(releaseJobs.length).toBeGreaterThan(5)
    for (const [id, found] of releaseJobs) {
      const cached = (found.steps ?? []).filter((step) => step.with?.["cargo-cache"] !== undefined)
      const rustCache = (found.steps ?? []).filter((step) => step.uses?.startsWith("Swatinem/rust-cache@"))
      expect({ id, cached: cached.length, rustCache: rustCache.length }).toEqual({ id, cached: 0, rustCache: 0 })
    }
    const verify = job(parsed, "verify")
    expect(verify.if).toBeUndefined()
  })

  it("generates the package and VSIX SBOMs from the built artefacts, not the source tree", async () => {
    const desktop = runText(job((await load(DESKTOP)).parsed, "supply-chain"))
    expect(desktop).not.toContain("syft scan dir:.")
    expect(desktop).toContain('for package in "$bundle"/*.msi "$bundle"/*.pkg "$bundle"/*.deb "$bundle"/*.rpm; do')
    expect(desktop).toContain('dpkg-deb -x "$package" "$work"')
    expect(desktop).toContain('--output "cyclonedx-json=$bundle/$name.cdx.json"')
    expect(desktop).toContain("cargo cyclonedx --manifest-path")
    expect(desktop.indexOf("cyclonedx-json")).toBeLessThan(desktop.indexOf("sha256sum -- * > SHA256SUMS"))
    const vscode = runText(job((await load(VSCODE)).parsed, "package"))
    expect(vscode).not.toContain("syft scan dir:sdks/vscode")
    expect(vscode).toContain('unzip -q "dist/ellmgate-${VERSION}.vsix" -d "${payload}"')
    expect(vscode).toContain('syft scan "dir:${payload}"')
    expect(vscode).toContain("sha256sum -- *.vsix *.cdx.json > SHA256SUMS")
  })

  it("attests every release file and every pushed image on the public repository only, from the jobs that attest", async () => {
    const ATTEST = /^actions\/attest-build-provenance@[0-9a-f]{40}$/
    const PUBLIC = "github.event.repository.visibility == 'public'"
    const { text, parsed } = await load(WORKFLOW)
    const release = job(parsed, "release")
    expect(release.permissions).toEqual({ contents: "read", "id-token": "write", attestations: "write" })
    const files = release.steps?.find((step) => step.uses?.startsWith("actions/attest-build-provenance@"))
    expect(files?.uses).toMatch(ATTEST)
    expect(files?.if).toBe(PUBLIC)
    expect(files?.with).toEqual({ "subject-path": "${{ runner.temp }}/assets/*" })
    const names = (release.steps ?? []).map((step) => step.name ?? "")
    expect(names.indexOf("SHA256SUMS over every file")).toBeLessThan(names.indexOf(files?.name ?? ""))
    expect(names.indexOf(files?.name ?? "")).toBeLessThan(names.indexOf("Publish the release"))
    const outcome = release.steps?.find((step) => step.name === "Add the attestation outcome to the release notes")
    expect(files?.id).toBe("attest")
    expect(outcome?.env?.FILES_OUTCOME).toBe("${{ steps.attest.outcome }}")
    expect(names.indexOf(files?.name ?? "")).toBeLessThan(names.indexOf(outcome?.name ?? ""))
    expect(names.indexOf(outcome?.name ?? "")).toBeLessThan(names.indexOf("Publish the release"))
    const sentence = outcome?.run ?? ""
    expect(sentence).toContain('if [ "${FILES_OUTCOME}" = "success" ]; then')
    expect(sentence).toContain("The attached files have no build provenance attestation for this release.")
    expect(sentence).toContain('gh api "repos/${GITHUB_REPOSITORY}/attestations/${DIGEST}"')
    expect(sentence).toContain("Not every server image has a build provenance attestation for this release.")
    const writer = release.steps?.find((step) => step.name === "Write the release notes")?.run ?? ""
    expect(writer).not.toContain("attestation")
    const notes = runText(release)
    expect(notes).toContain("gh attestation verify <file> --repo ${GITHUB_REPOSITORY}")
    expect(notes).toContain(
      "gh attestation verify oci://docker.io/${IMAGE_NAMESPACE}/ellmgate-<name>-community@<digest> --repo ${GITHUB_REPOSITORY}",
    )
    const images = await load(IMAGES)
    const publish = job(images.parsed, "publish")
    expect(publish.permissions).toEqual({ contents: "read", "id-token": "write", attestations: "write" })
    const image = publish.steps?.find((step) => step.uses?.startsWith("actions/attest-build-provenance@"))
    expect(image?.uses).toMatch(ATTEST)
    expect(image?.if).toBe(PUBLIC)
    expect(image?.with).toEqual({
      "subject-name": "docker.io/${{ steps.identity.outputs.image }}",
      "subject-digest": "${{ steps.push.outputs.digest }}",
      "push-to-registry": true,
      "create-storage-record": false,
    })
    const others = Object.entries(images.parsed.jobs).filter(([id]) => id !== "publish")
    expect(others.filter(([, found]) => found.permissions?.["id-token"] !== undefined)).toEqual([])
    for (const file of [DESKTOP, VSCODE]) expect((await load(file)).text).not.toContain("id-token")
    expect(text.match(/id-token: write/g)?.length).toBe(2)
  })

  it("pins every action by commit in the release path", async () => {
    for (const file of [WORKFLOW, DESKTOP, VSCODE, IMAGES]) {
      const { parsed } = await load(file)
      const uses = Object.values(parsed.jobs).flatMap((found) =>
        (found.steps ?? []).flatMap((step) => (step.uses ? [step.uses] : [])),
      )
      expect(uses.length).toBeGreaterThan(0)
      expect({ file, unpinned: uses.filter((ref) => !PINNED_ACTION.test(ref) && !LOCAL_ACTION.test(ref)) }).toEqual({
        file,
        unpinned: [],
      })
    }
    const calls = Object.values((await load(WORKFLOW)).parsed.jobs).flatMap((found) => (found.uses ? [found.uses] : []))
    expect(calls.sort()).toEqual([DESKTOP, IMAGES, VSCODE].map((file) => `./${file}`).sort())
  })

  it("ships in the Community tree with every workflow it calls", () => {
    const excludePaths = loadEditions(REPO_ROOT).excludePaths
    for (const file of [WORKFLOW, DESKTOP, VSCODE, IMAGES]) {
      expect({ file, excluded: isExcluded(file, excludePaths) }).toEqual({ file, excluded: false })
    }
  })

  it("keeps macOS packages out of the public repository until they are signed", async () => {
    const desktop = (await load(DESKTOP)).text
    expect(desktop).toContain("github.repository != 'VINDCOM-HQ/ellmgate'")
    expect(desktop).toContain("needs.macos-pkg.result == 'skipped' && github.repository == 'VINDCOM-HQ/ellmgate'")
  })

  it("never lets a failed attestation block a release", async () => {
    for (const file of [WORKFLOW, IMAGES]) {
      const { text } = await load(file)
      const attest = /continue-on-error: true\n\s+uses: actions\/attest-build-provenance@/g
      expect({ file, nonBlocking: (text.match(attest) ?? []).length > 0 }).toEqual({ file, nonBlocking: true })
    }
  })

  it("builds release artefacts without any download or build cache", async () => {
    const desktop = (await load(DESKTOP)).text
    const toolchains = (desktop.match(/uses: \.\/\.github\/actions\/prepare-toolchain/g) ?? []).length
    expect((desktop.match(/bun-cache: /g) ?? []).length).toBe(toolchains)
    expect((await load(WORKFLOW)).text).toContain('bun-cache: "false"')
    expect((await load(VSCODE)).text).toContain("no-cache: ${{ inputs.version != '' || inputs.release == true }}")
  })

  it("never hands a cache input an expression that is empty on pull requests", async () => {
    for (const file of [DESKTOP, VSCODE]) {
      const { text } = await load(file)
      const cacheInputs = text.match(/^\s+(?:no-cache|bun-cache): .+$/gm) ?? []
      const bareRelease = cacheInputs.filter((line) => /\|\| inputs\.release \}\}$/.test(line))
      expect({ file, found: cacheInputs.length > 0, bareRelease }).toEqual({ file, found: true, bareRelease: [] })
    }
  })

  it("pushes only the archive whose hash and digest the scanning build job recorded as its own outputs", async () => {
    const images = await load(IMAGES)
    const build = job(images.parsed, "build")
    for (const name of IMAGE_NAMES) {
      expect(build.outputs?.[`${name}-digest`]).toBe(`\${{ steps.record.outputs.${name}-digest }}`)
      expect(build.outputs?.[`${name}-archive-sha256`]).toBe(`\${{ steps.record.outputs.${name}-archive-sha256 }}`)
    }
    const steps = build.steps ?? []
    const record = steps.find((step) => step.id === "record")
    const scan = steps.findIndex((step) => step.name === "Scan the archived image (fails on high or critical)")
    expect(steps.findIndex((step) => step.id === "record")).toBeGreaterThan(scan)
    expect(record?.env).toEqual({ NAME: "${{ matrix.name }}", DIGEST: "${{ steps.oci.outputs.digest }}" })
    const check = job(images.parsed, "publish").steps?.find((step) => step.id === "archive")
    expect(check?.env).toEqual({
      SCANNED: "${{ needs.build.outputs[format('{0}-digest', matrix.name)] }}",
      ARCHIVE_SHA256: "${{ needs.build.outputs[format('{0}-archive-sha256', matrix.name)] }}",
    })
    const run = check?.run ?? ""
    expect(run).not.toContain("SCANNED=$(tr -d")
    expect(run.indexOf('sha256sum "${OCI}/image.oci.tar"')).toBeLessThan(run.indexOf("tar -xf"))
  })
})
