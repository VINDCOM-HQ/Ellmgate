import {
  type Entry,
  isRecord,
  type Parser,
  parseActionUses,
  parseBunLock,
  parseCargoLock,
  parseImageRefs,
  parsePackageLock,
  parseProviderLock,
  parseToolsLock,
} from "./entries.ts"

const WORKFLOW_VERSION_PIN = /^\s+([A-Z][A-Z0-9_]*)_VERSION:\s*["']?(v?\d+\.\d+(?:\.\d+)?)["']?\s*$/gm
const WORKFLOW_TOOLCHAIN = /^\s+toolchain:\s*["']?(\d+\.\d+(?:\.\d+)?)["']?\s*$/gm
const RUST_CHANNEL = /^\s*channel\s*=\s*"(\d+\.\d+(?:\.\d+)?)"/m
const PACKAGE_MANAGER = /^bun@(\d+\.\d+\.\d+)$/
const TEST_SOURCE =
  /(?:\.test\.ts|\.spec\.ts|\.d\.ts|\.test-support\.ts)$|(?:^|\/)(?:test|tests|__tests__|fixtures|testdata|e2e)\//

const WORKFLOW_TOOLS: Record<string, { kind: "tool" | "crate"; name: string; hint?: string }> = {
  GITLEAKS: { kind: "tool", name: "gitleaks/gitleaks" },
  TOFU: { kind: "tool", name: "opentofu/opentofu" },
  CARGO_CYCLONEDX: { kind: "crate", name: "cargo-cyclonedx" },
  WIX: { kind: "tool", name: "wixtoolset/wix" },
  PGVECTOR: { kind: "tool", name: "pgvector/pgvector" },
}

function rustRelease(channel: string): string {
  return channel.split(".").length === 2 ? `${channel}.0` : channel
}

export function parseWorkflowPins(file: string, text: string): Entry[] {
  const pins = [...text.matchAll(WORKFLOW_VERSION_PIN)].flatMap(([, name, raw]): Entry[] => {
    if (!name || !raw) return []
    const version = raw.replace(/^v/, "")
    const tool = WORKFLOW_TOOLS[name]
    if (!tool) return [{ kind: "unverified", name: `${name}_VERSION`, version: raw, file }]
    return [{ kind: tool.kind, name: tool.name, version, file }]
  })
  const toolchains = [...text.matchAll(WORKFLOW_TOOLCHAIN)].flatMap(([, channel]): Entry[] =>
    channel ? [{ kind: "tool", name: "rust-lang/rust", version: rustRelease(channel), file }] : [],
  )
  return [...pins, ...toolchains]
}

export function parseRustToolchain(file: string, text: string): Entry[] {
  const channel = RUST_CHANNEL.exec(text)?.[1] ?? /^\s*(\d+\.\d+(?:\.\d+)?)\s*$/.exec(text)?.[1]
  return channel ? [{ kind: "tool", name: "rust-lang/rust", version: rustRelease(channel), file }] : []
}

export function parsePackageManager(file: string, text: string): Entry[] {
  const parsed: unknown = JSON.parse(text)
  if (!isRecord(parsed) || typeof parsed.packageManager !== "string") return []
  const bun = PACKAGE_MANAGER.exec(parsed.packageManager)
  if (bun?.[1]) return [{ kind: "tool", name: "oven-sh/bun", version: bun[1], hint: "bun", file }]
  return [{ kind: "unverified", name: "packageManager", version: parsed.packageManager, file }]
}

export function parsersFor(path: string): Parser[] {
  const base = path.slice(path.lastIndexOf("/") + 1)
  if (base === "bun.lock") return [parseBunLock]
  if (base === "package-lock.json") return [parsePackageLock]
  if (base === "Cargo.lock") return [parseCargoLock]
  if (base === "tools.lock.json") return [parseToolsLock]
  if (base === ".terraform.lock.hcl") return [parseProviderLock]
  if (base === "rust-toolchain.toml" || base === "rust-toolchain") return [parseRustToolchain]
  if (path === "package.json") return [parsePackageManager]
  if (path.startsWith(".github/") && /\.ya?ml$/.test(base)) return [parseActionUses, parseImageRefs, parseWorkflowPins]
  const containerFile =
    /^(?:Dockerfile|Containerfile)/.test(base) || /\.(?:Dockerfile|Containerfile|dockerfile|containerfile)$/.test(base)
  if (containerFile && !base.endsWith(".dockerignore")) return [parseImageRefs]
  if (/\.ya?ml$/.test(base) || base.endsWith(".env")) return [parseImageRefs]
  if (/\.(?:ts|mts|js|mjs)$/.test(base) && !TEST_SOURCE.test(path)) return [parseImageRefs]
  return []
}
