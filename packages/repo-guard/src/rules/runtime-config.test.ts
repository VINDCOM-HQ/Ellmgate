import { describe, expect, it } from "bun:test"
import { lines, runRule } from "../testing/helpers"

describe("runtime-config in Dockerfiles", () => {
  it("allows the product version and BuildKit's platform arguments", () => {
    const dockerfile = [
      "FROM base AS build",
      "ARG TARGETARCH",
      "ARG ELLMGATE_VERSION",
      'LABEL org.opencontainers.image.version="${ELLMGATE_VERSION}"',
      "ENV ADMIN_CONSOLE_VERSION=${ELLMGATE_VERSION}",
      "ENV NODE_ENV=production",
    ].join("\n")
    expect(runRule("runtime-config", "packages/app/Dockerfile", dockerfile)).toEqual([])
  })

  it("flags a build argument that would bake a deployment value into the image", () => {
    const dockerfile = ["FROM base", "ARG VITE_ELLMGATE_GATEWAY_URL", "ARG SSO_CLIENT_ID=web"].join("\n")
    expect(lines(runRule("runtime-config", "packages/app/Dockerfile", dockerfile))).toEqual([2, 3])
  })

  it("flags an ENV that copies a value other than a build input into the image", () => {
    const dockerfile = ["FROM base", "ENV GATEWAY_URL=$GATEWAY_URL", "ENV A=1 \\", "    B=${DOMAIN}"].join("\n")
    expect(lines(runRule("runtime-config", "packages/app/Dockerfile", dockerfile))).toEqual([2, 3])
  })

  it("reads Dockerfiles with another name and ignores comments", () => {
    const dockerfile = ["# ARG NOT_A_BUILD_ARG", "FROM base", "ARG API_URL"].join("\n")
    expect(lines(runRule("runtime-config", "deploy/web.Dockerfile", dockerfile))).toEqual([3])
  })
})

describe("runtime-config in TypeScript and Svelte", () => {
  it("flags SvelteKit's build-time environment modules", () => {
    const source = 'import { PUBLIC_URL } from "$env/static/public"\nimport { env } from "$env/dynamic/private"\n'
    expect(lines(runRule("runtime-config", "packages/app/src/a.ts", source))).toEqual([1])
  })

  it("flags a compiled-in Vite setting but not the WebUI's runtime fallback object", () => {
    const source = [
      "const url = import.meta.env.VITE_ELLMGATE_GATEWAY_URL",
      'const key = import.meta.env["VITE_ELLMGATE_SSO_CLIENT_ID"]',
      "const build = import.meta.env",
      "const dev = import.meta.env.DEV",
    ].join("\n")
    expect(lines(runRule("runtime-config", "packages/app/src/a.ts", source))).toEqual([1, 2])
  })

  it("ignores the words inside strings and in tests", () => {
    expect(runRule("runtime-config", "packages/app/src/a.ts", 'const s = "import.meta.env.VITE_X"\n')).toEqual([])
    expect(runRule("runtime-config", "packages/app/src/a.test.ts", "const x = import.meta.env.VITE_X\n")).toEqual([])
  })

  it("checks Svelte script blocks", () => {
    const component = '<script lang="ts">\n  import { SECRET } from "$env/static/private"\n</script>\n<p>x</p>\n'
    expect(lines(runRule("runtime-config", "packages/app/src/A.svelte", component))).toEqual([2])
  })

  it("does not apply to the Desktop app or the SDKs, which are not container images", () => {
    const source = "const url = import.meta.env.VITE_ELLMGATE_GATEWAY_URL\n"
    expect(runRule("runtime-config", "packages/desktop/ui/src/a.ts", source)).toEqual([])
    expect(runRule("runtime-config", "sdks/vscode/src/a.ts", source)).toEqual([])
  })
})

describe("runtime-config in Rust", () => {
  it("allows Cargo values and build metadata", () => {
    const source = [
      'const NAME: &str = env!("CARGO_PKG_NAME");',
      'include!(concat!(env!("OUT_DIR"), "/v.rs"));',
      'let commit = option_env!("ELLMGATE_BUILD_COMMIT");',
      'let version = option_env!("ELLMGATE_VERSION");',
    ].join("\n")
    expect(runRule("runtime-config", "packages/gateway/src/a.rs", source)).toEqual([])
  })

  it("flags a deployment value compiled into the binary", () => {
    const source = 'const URL: &str = env!("GATEWAY_URL");\nlet port = option_env! ( "ELLMGATE_PORT" );\n'
    expect(lines(runRule("runtime-config", "packages/gateway/src/a.rs", source))).toEqual([1, 2])
  })

  it("does not apply to Rust tests or the Desktop app", () => {
    const source = 'let port = option_env!("ELLMGATE_PORT");\n'
    expect(runRule("runtime-config", "packages/gateway/tests/a.rs", source)).toEqual([])
    expect(runRule("runtime-config", "packages/desktop/src-tauri/src/a.rs", source)).toEqual([])
  })
})
