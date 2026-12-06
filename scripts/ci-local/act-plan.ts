import { createHash } from "node:crypto"
import type { EventName } from "./triggers.ts"

export const BASE_IMAGES = {
  "24.04": "ghcr.io/catthehacker/ubuntu@sha256:7bf3a8afc2bbfe7fdaf4b9d2716cb2f3634fd21e4f38e26aa17a12cfda80d721",
  "22.04": "ghcr.io/catthehacker/ubuntu@sha256:ea5be5ec34ad75d9888de64bb0d8880c92d781bfc555792a4de2381339e799f0",
} as const

export type UbuntuRelease = keyof typeof BASE_IMAGES

export const RUNNER_LABELS: Readonly<Record<string, UbuntuRelease>> = {
  "ubuntu-24.04": "24.04",
  "ubuntu-24.04-16core": "24.04",
  "ubuntu-latest": "24.04",
  "ubuntu-22.04": "22.04",
}

export const JOB_ENV: Readonly<Record<string, string>> = {
  CARGO_BUILD_JOBS: "2",
  CARGO_INCREMENTAL: "0",
}

export const GITHUB_REMOTE = "https://github.com/VINDCOM-HQ/ellmgate-internal.git"

export type Revision = { readonly branch: string; readonly sha: string }

export type ActPlan = {
  readonly workflowFile: string
  readonly event: EventName
  readonly eventPath: string
  readonly artifactDir: string
  readonly runnerImages: Readonly<Record<UbuntuRelease, string>>
  readonly job?: string
  readonly withGithubToken: boolean
}

const RUSTUP_VERSION = "1.29.3"
const RUSTUP_SHA256 = "b1c8cb14e30889e7e2999e6b69e62d9e9b9ffc0f4df8180564d306d9680e6c55"

export function runnerDockerfile(release: UbuntuRelease): string {
  const rustupUrl = `https://static.rust-lang.org/rustup/archive/${RUSTUP_VERSION}/x86_64-unknown-linux-gnu/rustup-init`
  return [
    `FROM ${BASE_IMAGES[release]}`,
    "ENV RUSTUP_HOME=/usr/local/rustup CARGO_HOME=/usr/local/cargo PATH=/usr/local/cargo/bin:$PATH",
    [
      `RUN curl -fsSLo /tmp/rustup-init "${rustupUrl}"`,
      `echo "${RUSTUP_SHA256}  /tmp/rustup-init" | sha256sum -c -`,
      "chmod 0755 /tmp/rustup-init",
      "/tmp/rustup-init -y --no-modify-path --profile minimal --default-toolchain none",
      "rm -f /tmp/rustup-init",
      'chmod -R a+rwX "$RUSTUP_HOME" "$CARGO_HOME"',
      "git config --system --add safe.directory '*'",
    ].join(" \\\n    && "),
    "",
  ].join("\n")
}

export function runnerImageTag(dockerfile: string): string {
  const digest = createHash("sha256").update(dockerfile).digest("hex")
  return `ellmgate-ci-runner:${digest.slice(0, 16)}`
}

export function actArguments(plan: ActPlan): string[] {
  const platforms = Object.entries(RUNNER_LABELS).flatMap(([label, release]) => [
    "-P",
    `${label}=${plan.runnerImages[release]}`,
  ])
  const env = Object.entries(JOB_ENV).flatMap(([name, value]) => ["--env", `${name}=${value}`])
  return [
    plan.event,
    "-W",
    plan.workflowFile,
    "-e",
    plan.eventPath,
    "--json",
    "--bind",
    "--pull=false",
    "--concurrent-jobs",
    "1",
    "--container-architecture",
    "linux/amd64",
    "--artifact-server-path",
    plan.artifactDir,
    "--no-cache-server",
    "--defaultbranch",
    "main",
    "--secret-file",
    "",
    "--var-file",
    "",
    "--input-file",
    "",
    "--rm",
    ...platforms,
    ...env,
    ...(plan.withGithubToken ? ["-s", "GITHUB_TOKEN"] : []),
    ...(plan.job ? ["-j", plan.job] : []),
  ]
}

export function dockerDesktopPath(windowsPath: string): string {
  const match = /^([A-Za-z]):[\\/](.*)$/.exec(windowsPath)
  if (!match) throw new Error(`not an absolute Windows path: ${windowsPath}`)
  const [, drive = "", rest = ""] = match
  const tail = rest.replace(/\\/g, "/").replace(/\/+$/, "")
  return `/run/desktop/mnt/host/${drive.toLowerCase()}${tail === "" ? "" : `/${tail}`}`
}

export type LauncherPlan = {
  readonly vmRoot: string
  readonly image: string
  readonly act: string
  readonly cwd: string
  readonly withGithubToken: boolean
}

export function containerLauncher(plan: LauncherPlan, args: readonly string[]): string[] {
  return [
    "docker",
    "run",
    "--rm",
    "--network",
    "host",
    "-v",
    "/var/run/docker.sock:/var/run/docker.sock",
    "-v",
    `${plan.vmRoot}:${plan.vmRoot}`,
    "-w",
    plan.cwd,
    "-e",
    `HOME=${plan.vmRoot}/act-home`,
    ...(plan.withGithubToken ? ["-e", "GITHUB_TOKEN"] : []),
    "--entrypoint",
    plan.act,
    plan.image,
    ...args,
  ]
}

const REPOSITORY = {
  full_name: "VINDCOM-HQ/ellmgate-internal",
  name: "ellmgate-internal",
  owner: { login: "VINDCOM-HQ" },
  default_branch: "main",
  fork: false,
  private: true,
}

export function eventPayload(event: EventName, base: Revision, head: Revision): Record<string, unknown> {
  if (event === "push") {
    return { ref: `refs/heads/${head.branch}`, before: base.sha, after: head.sha, repository: REPOSITORY }
  }
  return {
    action: "synchronize",
    number: 0,
    pull_request: {
      number: 0,
      draft: false,
      labels: [],
      base: { ref: base.branch, sha: base.sha, repo: REPOSITORY },
      head: { ref: head.branch, sha: head.sha, repo: REPOSITORY },
    },
    repository: REPOSITORY,
  }
}
