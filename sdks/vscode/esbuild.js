const esbuild = require("esbuild")
const fs = require("fs")
const path = require("path")

const WORKSPACE_IMPORT = /^@vindcom\/(platform-core|enterprise-core|enterprise-core-ee)\/(.+)$/
const ENTERPRISE_ONLY_PACKAGE = "enterprise-core-ee"
const MISSING_ENTERPRISE_NAMESPACE = "ellmgate-enterprise-unavailable"

function isTestHelper(subpath) {
  return subpath === "testing" || subpath.startsWith("testing/")
}

function workspaceSourceFile(pkg, subpath) {
  const parent = pkg === ENTERPRISE_ONLY_PACKAGE ? "../../ee" : "../../packages"
  return path.resolve(__dirname, parent, pkg, "src", `${subpath}.ts`)
}

function resolveWorkspaceImport(args) {
  const parts = WORKSPACE_IMPORT.exec(args.path)
  if (parts === null) return undefined
  const pkg = parts[1]
  const subpath = parts[2]
  if (isTestHelper(subpath)) {
    return { errors: [{ text: `${args.path} is a test helper and cannot be bundled into the extension` }] }
  }
  const file = workspaceSourceFile(pkg, subpath)
  if (pkg === ENTERPRISE_ONLY_PACKAGE && !fs.existsSync(file)) {
    return { path: args.path, namespace: MISSING_ENTERPRISE_NAMESPACE }
  }
  return { path: file }
}

const ENGINE_SDK_ROOT = path.resolve(__dirname, "../../packages/sdk/js")
const ENGINE_SDK_EXPORTS = require("../../packages/sdk/js/package.json").exports

function resolveEngineSdkImport(args) {
  const subpath = args.path === "@ellmgate-ai/sdk" ? "." : `.${args.path.slice("@ellmgate-ai/sdk".length)}`
  const target = ENGINE_SDK_EXPORTS[subpath]
  if (typeof target !== "string") return { errors: [{ text: `${args.path} is not an exported SDK entry` }] }
  return { path: path.resolve(ENGINE_SDK_ROOT, target) }
}

const UTIL_IMPORT = /^@ellmgate-ai\/util\/([a-z-]+)$/

function resolveUtilImport(args) {
  const parts = UTIL_IMPORT.exec(args.path)
  if (parts === null) return undefined
  return { path: path.resolve(__dirname, "../../packages/util/src", `${parts[1]}.ts`) }
}

const workspacePackagesPlugin = {
  name: "workspace-packages",
  setup(build) {
    build.onResolve({ filter: /^@ellmgate-ai\/sdk(\/[a-z-]+)?$/ }, resolveEngineSdkImport)
    build.onResolve({ filter: /^@ellmgate-ai\/util\// }, resolveUtilImport)
    build.onResolve({ filter: /^@vindcom\// }, resolveWorkspaceImport)
    build.onLoad({ filter: /.*/, namespace: MISSING_ENTERPRISE_NAMESPACE }, () => ({
      contents: 'throw new Error("This module is part of the Enterprise edition and is not installed.")',
      loader: "js",
    }))
  },
}

function hostDefines(production) {
  return {
    EXTENSION_VERSION: JSON.stringify(require("./package.json").version),
    ELLMGATE_RUNTIME_SEAMS: "false",
    ELLMGATE_RELEASE_BUILD: JSON.stringify(production),
  }
}

function hostTarget(production) {
  return {
    entryPoints: ["src/extension.ts"],
    outfile: "dist/extension.js",
    platform: "node",
    format: "cjs",
    bundle: true,
    minify: production,
    sourcemap: !production,
    sourcesContent: false,
    external: ["vscode", "bun", "bun:ffi", "bun:sqlite"],
    define: hostDefines(production),
    plugins: [workspacePackagesPlugin],
  }
}

function webviewTarget(production) {
  return {
    entryPoints: ["src/webview/main.tsx"],
    outfile: "dist/webview/main.js",
    platform: "browser",
    format: "iife",
    target: ["es2022"],
    bundle: true,
    minify: production,
    sourcemap: !production,
    jsx: "automatic",
    jsxImportSource: "preact",
    loader: { ".woff2": "file", ".svg": "dataurl" },
  }
}

const INTEGRATION_TESTS = ["attachments", "engine-flows", "extension", "harness-flows"]

function listedIntegrationTests() {
  const found = fs
    .readdirSync("src/test")
    .filter((name) => name.endsWith(".test.ts"))
    .map((name) => name.slice(0, -".test.ts".length))
    .sort()
  const listed = [...INTEGRATION_TESTS].sort()
  if (found.join() !== listed.join()) {
    throw new Error(`src/test holds ${found.join(", ")} but esbuild.js lists ${listed.join(", ")}`)
  }
  return INTEGRATION_TESTS.map((name) => `src/test/${name}.test.ts`)
}

function integrationTestTarget() {
  return {
    entryPoints: listedIntegrationTests(),
    outdir: "out/test",
    platform: "node",
    format: "cjs",
    bundle: true,
    sourcemap: true,
    sourcesContent: false,
    external: ["vscode"],
    define: hostDefines(false),
    plugins: [workspacePackagesPlugin],
  }
}

function readMode(argv) {
  return {
    production: argv.includes("--production"),
    watch: argv.includes("--watch"),
    tests: argv.includes("--tests"),
  }
}

function bundleTargets(mode) {
  if (mode.tests) return [integrationTestTarget()]
  return [hostTarget(mode.production), webviewTarget(mode.production)]
}

async function buildOnce(targets) {
  await Promise.all(targets.map((target) => esbuild.build({ ...target, logLevel: "warning" })))
}

async function watchForever(targets) {
  const contexts = await Promise.all(targets.map((target) => esbuild.context({ ...target, logLevel: "info" })))
  await Promise.all(contexts.map((context) => context.watch()))
}

async function run(argv) {
  const mode = readMode(argv)
  const targets = bundleTargets(mode)
  if (mode.watch) {
    await watchForever(targets)
    return
  }
  await buildOnce(targets)
}

module.exports = { hostDefines, workspacePackagesPlugin }

if (require.main === module) {
  run(process.argv.slice(2)).catch((error) => {
    const reason = error instanceof Error ? error.message : String(error)
    process.stderr.write(`VS Code extension build failed: ${reason}\n`)
    process.exitCode = 1
  })
}
