import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import path from "node:path"
import { REPO_ROOT } from "@ellmgate-ai/script"
import { z } from "zod"
import { LOGDIR_HELPER, SELINUX_MODULE } from "./linux-layout"

const Step = z.object({
  name: z.string().optional(),
  uses: z.string().optional(),
  run: z.string().optional(),
  if: z.string().optional(),
  with: z.record(z.string(), z.unknown()).optional(),
})
const Job = z.object({
  name: z.string().optional(),
  "runs-on": z.string(),
  env: z.record(z.string(), z.string()).optional(),
  steps: z.array(Step),
})
const Workflow = z.object({
  on: z.object({ pull_request: z.object({ paths: z.array(z.string()) }) }),
  jobs: z.record(z.string(), Job),
})

const read = (relative: string) => readFileSync(path.join(REPO_ROOT, relative), "utf8")
const security = Workflow.parse(Bun.YAML.parse(read(".github/workflows/local-storage-security.yml")))
const desktop = read(".github/workflows/desktop.yml")
const smoke = read("packaging/linux/smoke-test.sh")
const logdirTest = read("packaging/linux/logdir-test.sh")
const buildCli = read("packaging/linux/build-cli.sh")
const buildLogdir = read("packaging/linux/build-logdir.sh")
const DIGEST = /^[a-z0-9./-]+:[\w.-]+@sha256:[a-f0-9]{64}$/

function job(id: string) {
  const found = security.jobs[id]
  if (!found) throw new Error(`local-storage-security.yml has no ${id} job`)
  return found
}

function images(value: string | undefined): readonly string[] {
  return (value ?? "").split(/\s+/).filter((image) => image.length > 0)
}

describe("machine log folder helper in pull requests", () => {
  const helper = job("machine-log-folder-helper")
  const runs = helper.steps.map((step) => step.run ?? "").join("\n")

  it("runs when the helper, its tests, the SELinux module or the log folder script change", () => {
    expect(security.on.pull_request.paths).toEqual(
      expect.arrayContaining([
        "packages/logdir-rs/**",
        "packages/local-storage-rs/**",
        "packaging/linux/build-logdir.sh",
        "packaging/linux/check-static.sh",
        "packaging/linux/logdir-test.sh",
        "packaging/linux/tmpfiles/**",
        "packaging/linux/selinux/**",
        "packaging/mdm/common/ellmgate-log-folder.sh",
      ]),
    )
  })

  it("lints and tests the helper's decisions on Linux and macOS", () => {
    const step = job("protected-storage").steps.find((entry) => entry.name === "Machine log folder helper decisions")
    expect(step?.if).toBe("runner.os != 'Windows'")
    expect(step?.run).toContain("cargo fmt --manifest-path packages/logdir-rs/Cargo.toml --all -- --check")
    expect(step?.run).toContain("cargo test --locked --manifest-path packages/logdir-rs/Cargo.toml --workspace")
    expect(step?.run).toContain(
      "cargo clippy --locked --manifest-path packages/logdir-rs/Cargo.toml --workspace --all-targets -- -D warnings",
    )
  })

  it("builds the static helper, the glibc 2.28 probe and the module in digest-pinned AlmaLinux 8", () => {
    expect(helper.env?.BUILD_IMAGE).toMatch(DIGEST)
    expect(helper.env?.BUILD_IMAGE?.startsWith("almalinux:8.")).toBe(true)
    expect(runs).toContain("dnf install -y --setopt=install_weak_deps=False gcc make selinux-policy-devel")
    expect(runs).toContain('sh packaging/linux/build-logdir.sh "$RUST_TARGET" "$RUNNER_TEMP/logdir" --probe --selinux')
    expect(runs).toContain('sh packaging/linux/check-glibc.sh 2.28 "$RUNNER_TEMP/logdir/log-folder-probe"')
    expect(runs).not.toContain('check-glibc.sh 2.28 "$RUNNER_TEMP/logdir/ellmgate-logdir"')
    expect(runs).toContain('sh packaging/linux/check-static.sh "$RUNNER_TEMP/logdir/ellmgate-logdir"')
    const toolchain = helper.steps.find((entry) => entry.uses === "./.github/actions/rust-toolchain")
    expect(toolchain?.with?.targets).toBe("x86_64-unknown-linux-musl")
  })

  it("proves the helper and the client fallback on AlmaLinux 8, 9 and 10, Debian 12 and Ubuntu 22.04 and 24.04", () => {
    const tested = images(helper.env?.TEST_IMAGES)
    for (const image of tested) expect(image).toMatch(DIGEST)
    expect(tested.map((image) => image.split(":")[0] + ":" + image.split(":")[1]?.split("-")[0])).toEqual([
      "almalinux:8.10",
      "almalinux:9.9",
      "almalinux:10.3",
      "debian:bookworm",
      "ubuntu:jammy",
      "ubuntu:noble",
    ])
    for (const image of tested) expect(desktop).toContain(`image: ${image}`)
    expect(runs).toContain("sh /packaging/linux/logdir-test.sh")
    expect(runs).toContain("--stage /logdir/ellmgate-logdir /packaging/mdm/common/ellmgate-log-folder.sh")
    expect(runs).toContain("--probe /logdir/log-folder-probe")
    expect(runs).not.toContain("--privileged")
  })

  it("links the SELinux module into the targeted policy of every EL release", () => {
    const selinux = images(helper.env?.SELINUX_IMAGES)
    expect(selinux.map((image) => image.split("-")[0])).toEqual(["almalinux:8.10", "almalinux:9.9", "almalinux:10.3"])
    expect(runs).toContain("sh /packaging/linux/selinux/check-module.sh /logdir/ellmgate_logdir.pp")
  })
})

describe("machine log folder helper in the release packages", () => {
  it("is built with the SELinux module next to the engine in the AlmaLinux 8 CLI build", () => {
    expect(buildCli).toContain("selinux-policy-devel")
    expect(buildCli).toContain('sh "$ROOT/packaging/linux/build-logdir.sh" "$TARGET" "$OUT" --selinux')
    expect(buildCli).toContain('"$OUT/ellmgate-logdir"')
    expect(buildLogdir).toContain("make -f /usr/share/selinux/devel/Makefile")
    expect(buildLogdir).toContain("cargo build --locked --release")
    expect(buildLogdir).toContain("*-unknown-linux-gnu) HELPER_TARGET=${TARGET%-gnu}-musl ;;")
    expect(buildLogdir).toContain('RUSTFLAGS="-C target-feature=+crt-static"')
    expect(buildLogdir).toContain('--target "$HELPER_TARGET" -p ellmgate-logdir')
    expect(buildLogdir).toContain('sh "$ROOT/packaging/linux/check-static.sh" "$OUT/ellmgate-logdir"')
    expect(buildCli).toContain('sh "$ROOT/packaging/linux/check-static.sh" "$OUT/ellmgate-logdir"')
    expect(buildCli).not.toMatch(/check-glibc\.sh[^\n]*ellmgate-logdir/)
    expect(desktop).toContain("rust-targets: x86_64-unknown-linux-gnu,x86_64-unknown-linux-musl")
  })

  it("is packed into every base, legacy and previous package build", () => {
    expect(desktop.match(/--logdir "\$RUNNER_TEMP\/linux-cli\/ellmgate-logdir"/g)?.length).toBe(3)
    expect(desktop.match(/--selinux-module "\$RUNNER_TEMP\/linux-cli\/ellmgate_logdir\.pp"/g)?.length).toBe(3)
  })

  it("is checked by the install tests: only the helper is set-user-ID and each user gets only its own folder", () => {
    expect(smoke).toContain(`LOGDIR_HELPER=${LOGDIR_HELPER}`)
    expect(smoke).toContain(`SELINUX_MODULE=${SELINUX_MODULE}`)
    expect(smoke).toContain("-perm /6000 -path '*ellmgate*' ! -path \"$LOGDIR_HELPER\"")
    expect(smoke).toContain('"root:root 4755" ] || fail "$LOGDIR_HELPER is not root:root 4755"')
    expect(smoke).toContain('sh "$(dirname "$0")/logdir-test.sh"')
    expect(smoke).toContain("expect_log_folder_lockdown postinst")
    expect(smoke).toContain('expect_log_folder_lockdown "the upgrade"')
    expect(smoke).not.toContain("1733")
  })

  it("proves the lockdown in the container test", () => {
    expect(logdirTest).toContain('[ "$(mode_of "$ROOT")" = "root:root 755" ]')
    expect(logdirTest).toContain('[ "$(mode_of "$HELPER")" = "root:root 4755" ]')
    expect(logdirTest).toContain('expect_helper 6 "$SECOND" "planted symbolic link"')
    expect(logdirTest).toContain("machine_log_folder_unavailable")
    expect(logdirTest).toContain('setpriv --reuid "$uid" --regid "$uid" --init-groups')
  })

  it("builds and checks the macOS helper with the other binaries", () => {
    expect(desktop).toContain(
      '(cd packages/logdir-rs && cargo build --locked --release --target "$target" -p ellmgate-logdir)',
    )
    expect(desktop).toContain('lipo -create -output "$universal/ellmgate-logdir"')
    expect(desktop).toContain('check "$RUNNER_TEMP/payload/bin/ellmgate-logdir" "$LOGDIR_SHA256"')
    expect(desktop).toContain('--logdir-helper "$payload/bin/ellmgate-logdir"')
  })
})
