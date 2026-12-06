import { readFileSync } from "node:fs"

export const DIGEST_PATTERN = /^sha256:[a-f0-9]{64}$/
export const IMMUTABLE_REF_PATTERN =
  /^(?:[a-z0-9.-]+\/)?[a-z0-9._-]+\/[a-z0-9._-]+(?::[A-Za-z0-9._-]+)?@sha256:[a-f0-9]{64}$/

const FORBIDDEN_TAGS = new Set(["latest", "develop-latest"])

export type ReleaseImage = {
  repository: string
  tag: string
  digest: string
  immutableRef: string
}

export type ReleaseManifest = {
  sourceSha: string
  candidateId: string
  workflowRunId?: string
  admin: ReleaseImage
  gateway: ReleaseImage
  hivemind?: ReleaseImage
}

export type ReleaseEdition = "community" | "enterprise"

export type ValidationFailure = {
  path: string
  reason: string
}

function tagOf(ref: string): string | null {
  const beforeDigest = ref.split("@")[0] ?? ""
  const slash = beforeDigest.lastIndexOf("/")
  const name = slash >= 0 ? beforeDigest.slice(slash + 1) : beforeDigest
  const colon = name.lastIndexOf(":")
  if (colon < 0) return null
  return name.slice(colon + 1)
}

export function validateImmutableImageRef(ref: string, path: string): ValidationFailure[] {
  const trimmed = ref.trim()
  if (trimmed.length === 0) {
    return [{ path, reason: "empty_image_reference" }]
  }
  if (!trimmed.includes("@sha256:")) {
    return [{ path, reason: "digest_required" }]
  }
  if (!IMMUTABLE_REF_PATTERN.test(trimmed)) {
    return [{ path, reason: "malformed_immutable_ref" }]
  }
  const digest = trimmed.slice(trimmed.lastIndexOf("@") + 1)
  if (!DIGEST_PATTERN.test(digest)) {
    return [{ path, reason: "malformed_digest" }]
  }
  const tag = tagOf(trimmed)
  if (tag && FORBIDDEN_TAGS.has(tag)) {
    return [{ path, reason: "mutable_tag_forbidden" }]
  }
  return []
}

function validateImage(image: ReleaseImage, path: string): ValidationFailure[] {
  const failures: ValidationFailure[] = []
  if (!image.repository.trim()) failures.push({ path: `${path}.repository`, reason: "empty_repository" })
  if (!image.tag.trim()) failures.push({ path: `${path}.tag`, reason: "empty_tag" })
  if (FORBIDDEN_TAGS.has(image.tag.trim())) {
    failures.push({ path: `${path}.tag`, reason: "mutable_tag_forbidden" })
  }
  if (!DIGEST_PATTERN.test(image.digest.trim())) {
    failures.push({ path: `${path}.digest`, reason: "malformed_digest" })
  }
  failures.push(...validateImmutableImageRef(image.immutableRef, `${path}.immutableRef`))
  if (image.immutableRef.includes(image.digest) === false && DIGEST_PATTERN.test(image.digest)) {
    failures.push({ path: `${path}.immutableRef`, reason: "digest_mismatch" })
  }
  return failures
}

export function validateReleaseManifest(
  manifest: ReleaseManifest,
  edition: ReleaseEdition = "enterprise",
): ValidationFailure[] {
  const failures: ValidationFailure[] = []
  if (!/^[a-f0-9]{40}$/.test(manifest.sourceSha)) {
    failures.push({ path: "sourceSha", reason: "malformed_source_sha" })
  }
  if (!manifest.candidateId.trim() || FORBIDDEN_TAGS.has(manifest.candidateId.trim())) {
    failures.push({ path: "candidateId", reason: "invalid_candidate_id" })
  }
  failures.push(...validateImage(manifest.admin, "admin"))
  failures.push(...validateImage(manifest.gateway, "gateway"))
  if (manifest.hivemind) {
    failures.push(...validateImage(manifest.hivemind, "hivemind"))
  } else if (edition === "enterprise") {
    failures.push({ path: "hivemind", reason: "enterprise_image_required" })
  }
  return failures
}

export function validateCourierWorkerSameRef(courierRef: string, workerRef: string): ValidationFailure[] {
  if (courierRef !== workerRef) {
    return [{ path: "hivemind-worker.image", reason: "courier_worker_digest_mismatch" }]
  }
  return validateImmutableImageRef(courierRef, "hivemind-courier.image")
}

export function parseReleaseEnv(text: string): Record<string, string> {
  const values: Record<string, string> = {}
  for (const line of text.split("\n")) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith("#")) continue
    const eq = trimmed.indexOf("=")
    if (eq < 1) continue
    values[trimmed.slice(0, eq)] = trimmed.slice(eq + 1)
  }
  return values
}

export function validateReleaseEnv(
  values: Record<string, string>,
  edition: ReleaseEdition = "enterprise",
): ValidationFailure[] {
  const failures: ValidationFailure[] = []
  for (const name of ["ADMIN_CONSOLE_IMAGE_REF", "GATEWAY_IMAGE_REF"] as const) {
    failures.push(...validateImmutableImageRef(values[name] ?? "", name))
  }
  if (edition === "enterprise" || values.HIVEMIND_COURIER_IMAGE_REF !== undefined) {
    failures.push(...validateImmutableImageRef(values.HIVEMIND_COURIER_IMAGE_REF ?? "", "HIVEMIND_COURIER_IMAGE_REF"))
    failures.push(
      ...validateCourierWorkerSameRef(values.HIVEMIND_COURIER_IMAGE_REF ?? "", values.HIVEMIND_COURIER_IMAGE_REF ?? ""),
    )
  }
  if (values.RELEASE_SOURCE_SHA && !/^[a-f0-9]{40}$/.test(values.RELEASE_SOURCE_SHA)) {
    failures.push({ path: "RELEASE_SOURCE_SHA", reason: "malformed_source_sha" })
  }
  return failures
}

export function readJsonManifest(path: string): ReleaseManifest {
  return JSON.parse(readFileSync(path, "utf8")) as ReleaseManifest
}

function printFailures(failures: ValidationFailure[]): never {
  for (const failure of failures) {
    process.stderr.write(`${failure.path}: ${failure.reason}\n`)
  }
  process.exit(1)
}

export function parseEditionFlag(argv: readonly string[]): ReleaseEdition | null {
  const index = argv.indexOf("--edition")
  if (index === -1) return "enterprise"
  const value = argv[index + 1]
  return value === "community" || value === "enterprise" ? value : null
}

const command = process.argv[2]
if (import.meta.main) {
  const edition = parseEditionFlag(process.argv)
  if (!edition) printFailures([{ path: "argv", reason: "unknown_edition" }])
  if (command === "validate") {
    const path = process.argv[3]
    if (!path) printFailures([{ path: "argv", reason: "manifest_path_required" }])
    const failures = validateReleaseManifest(readJsonManifest(path), edition)
    if (failures.length > 0) printFailures(failures)
    process.stdout.write("release-image-refs: ok\n")
  } else if (command === "validate-env") {
    const path = process.argv[3]
    if (!path) printFailures([{ path: "argv", reason: "env_path_required" }])
    const failures = validateReleaseEnv(parseReleaseEnv(readFileSync(path, "utf8")), edition)
    if (failures.length > 0) printFailures(failures)
    process.stdout.write("release-image-refs: ok\n")
  } else {
    printFailures([{ path: "argv", reason: "unknown_command" }])
  }
}
