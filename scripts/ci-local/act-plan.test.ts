import { describe, expect, it } from "bun:test"
import {
  actArguments,
  BASE_IMAGES,
  containerLauncher,
  dockerDesktopPath,
  eventPayload,
  githubRemote,
  githubRepository,
  RUNNER_LABELS,
  runnerDockerfile,
  runnerImageTag,
} from "./act-plan.ts"
import { failed, jobResults, progressLine } from "./results.ts"

const runnerImages = { "24.04": "ellmgate-ci-runner:24.04-a", "22.04": "ellmgate-ci-runner:22.04-b" }

const plan = {
  workflowFile: ".github/workflows/test.yml",
  event: "pull_request" as const,
  eventPath: "event.json",
  artifactDir: "artifacts",
  runnerImages,
  withGithubToken: false,
}

describe("actArguments", () => {
  it("runs one job at a time, bound to the snapshot, on the local runner images", () => {
    const args = actArguments(plan)
    expect(args.slice(0, 3)).toEqual(["pull_request", "-W", ".github/workflows/test.yml"])
    expect(args[args.indexOf("--concurrent-jobs") + 1]).toBe("1")
    expect(args).toContain("--bind")
    expect(args).toContain("--pull=false")
    expect(args).toContain("--no-cache-server")
    expect(args).toContain("ubuntu-24.04=ellmgate-ci-runner:24.04-a")
    expect(args).toContain("ubuntu-22.04=ellmgate-ci-runner:22.04-b")
    expect(args).toContain("CARGO_BUILD_JOBS=2")
  })

  it("never maps macOS or Windows runners", () => {
    expect(Object.keys(RUNNER_LABELS).some((label) => /macos|windows/.test(label))).toBe(false)
  })

  it("reads no secret, variable or input files from the checkout", () => {
    const args = actArguments(plan)
    for (const flag of ["--secret-file", "--var-file", "--input-file"]) expect(args[args.indexOf(flag) + 1]).toBe("")
  })

  it("passes the GitHub token only when asked, by name", () => {
    expect(actArguments(plan)).not.toContain("GITHUB_TOKEN")
    const args = actArguments({ ...plan, withGithubToken: true })
    expect(args[args.indexOf("-s") + 1]).toBe("GITHUB_TOKEN")
  })

  it("adds a job filter when one is given", () => {
    expect(actArguments({ ...plan, job: "unit" }).slice(-2)).toEqual(["-j", "unit"])
  })
})

describe("runner images", () => {
  it("pins every base image by digest", () => {
    for (const image of Object.values(BASE_IMAGES)) expect(image).toMatch(/@sha256:[0-9a-f]{64}$/)
  })

  it("builds each runner on its pinned base with a checksum-verified rustup", () => {
    const dockerfile = runnerDockerfile("24.04")
    expect(dockerfile.split("\n")[0]).toBe(`FROM ${BASE_IMAGES["24.04"]}`)
    expect(dockerfile).toMatch(/rustup\/archive\/\d+\.\d+\.\d+\/x86_64-unknown-linux-gnu\/rustup-init/)
    expect(dockerfile).toMatch(/"[0-9a-f]{64}  \/tmp\/rustup-init" \| sha256sum -c -/)
    expect(runnerDockerfile("22.04").split("\n")[0]).toBe(`FROM ${BASE_IMAGES["22.04"]}`)
  })

  it("names the local image after the Dockerfile it was built from", () => {
    const tag = runnerImageTag(runnerDockerfile("24.04"))
    expect(tag).toMatch(/^ellmgate-ci-runner:[0-9a-f]{16}$/)
    expect(runnerImageTag(runnerDockerfile("22.04"))).not.toBe(tag)
  })
})

describe("Docker Desktop launcher", () => {
  it("maps a Windows path to the Docker VM's view of the drive", () => {
    expect(dockerDesktopPath("D:\\ellmgate-ci\\checkout")).toBe("/run/desktop/mnt/host/d/ellmgate-ci/checkout")
    expect(dockerDesktopPath("C:/")).toBe("/run/desktop/mnt/host/c")
    expect(() => dockerDesktopPath("/home/x")).toThrow()
  })

  it("runs act in a container that sees the work folder at the same path as the daemon", () => {
    const vmRoot = "/run/desktop/mnt/host/d/ellmgate-ci"
    const command = containerLauncher(
      { vmRoot, image: "img", act: `${vmRoot}/tools/act`, cwd: `${vmRoot}/checkout`, withGithubToken: false },
      ["pull_request"],
    )
    expect(command).toContain(`${vmRoot}:${vmRoot}`)
    expect(command).toContain("/var/run/docker.sock:/var/run/docker.sock")
    expect(command.slice(-4)).toEqual(["--entrypoint", `${vmRoot}/tools/act`, "img", "pull_request"])
    expect(command).not.toContain("GITHUB_TOKEN")
  })

  it("forwards the token by name only", () => {
    const command = containerLauncher(
      { vmRoot: "/v", image: "img", act: "/v/act", cwd: "/v/c", withGithubToken: true },
      [],
    )
    expect(command[command.indexOf("GITHUB_TOKEN") - 1]).toBe("-e")
    expect(command.some((part) => part.startsWith("GITHUB_TOKEN="))).toBe(false)
  })
})

describe("eventPayload", () => {
  const base = { branch: "develop", sha: "a".repeat(40) }
  const head = { branch: "feat/x", sha: "b".repeat(40) }
  const repository = { owner: "example-org", name: "example-repo" }

  it("describes a same-repository pull request", () => {
    expect(eventPayload("pull_request", base, head, repository)).toMatchObject({
      pull_request: { base: { ref: "develop" }, head: { ref: "feat/x", repo: { fork: false } } },
    })
  })

  it("describes a branch push", () => {
    expect(eventPayload("push", base, head, repository)).toMatchObject({ ref: "refs/heads/feat/x", after: head.sha })
  })

  it("names the repository the checkout came from", () => {
    expect(eventPayload("push", base, head, repository)).toMatchObject({
      repository: { full_name: "example-org/example-repo", name: "example-repo", owner: { login: "example-org" } },
    })
  })
})

describe("githubRepository", () => {
  it("reads the HTTPS, SCP and SSH remote forms", () => {
    const expected = { owner: "example-org", name: "example-repo" }
    expect(githubRepository("https://github.com/example-org/example-repo.git")).toEqual(expected)
    expect(githubRepository("https://github.com/example-org/example-repo")).toEqual(expected)
    expect(githubRepository("git@github.com:example-org/example-repo.git")).toEqual(expected)
    expect(githubRepository("ssh://git@github.com/example-org/example-repo.git\n")).toEqual(expected)
  })

  it("refuses remotes that are not a github.com repository", () => {
    expect(githubRepository("https://gitlab.com/example-org/example-repo.git")).toBeNull()
    expect(githubRepository("https://github.com/example-org")).toBeNull()
    expect(githubRepository("https://github.com/example-org/repo/extra")).toBeNull()
    expect(githubRepository("https://github.com/-bad/example-repo.git")).toBeNull()
    expect(githubRepository("/local/path/repo")).toBeNull()
  })

  it("rebuilds the HTTPS remote", () => {
    expect(githubRemote({ owner: "example-org", name: "example-repo" })).toBe(
      "https://github.com/example-org/example-repo.git",
    )
  })
})

describe("jobResults", () => {
  it("collects the final result of each job", () => {
    const lines = [
      JSON.stringify({ job: "unit  ", msg: "⭐ Run Main bun test" }),
      JSON.stringify({ job: "unit  ", msg: "🏁  Job succeeded", jobResult: "success" }),
      JSON.stringify({ job: "lint", msg: "🏁  Job failed", jobResult: "failure" }),
      JSON.stringify({ job: "mac", msg: "🚧  Skipping unsupported platform -- Try running with `-P macos-26=...`" }),
      "not json",
    ]
    const results = jobResults(lines)
    expect(results).toEqual([
      { job: "unit", outcome: "success" },
      { job: "lint", outcome: "failure" },
      { job: "mac", outcome: "skipped" },
    ])
    expect(failed(results)).toBe(true)
    expect(progressLine(lines[1] ?? "")).toBe("unit: success")
    expect(progressLine("plain text")).toBeNull()
  })
})
