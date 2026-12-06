const SHIPPED_BY_PLATFORM: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  darwin: { arm64: "aarch64-apple-darwin", x64: "x86_64-apple-darwin" },
  linux: { arm64: "aarch64-unknown-linux-gnu", x64: "x86_64-unknown-linux-gnu" },
  win32: { x64: "x86_64-pc-windows-msvc" },
}

const SHIPPED_TARGETS: ReadonlySet<string> = new Set(
  Object.values(SHIPPED_BY_PLATFORM).flatMap((byArch) => Object.values(byArch)),
)

export const SIDECAR_DIR = "src-tauri/sidecars"

export function hostTarget(): string {
  const target = SHIPPED_BY_PLATFORM[process.platform]?.[process.arch]
  if (target) return target
  throw new Error(`The desktop app is not built for ${process.platform} on ${process.arch}`)
}

export const DEFAULT_TARGET = Bun.env.RUST_TARGET || hostTarget()

export function shippedTarget(target: string = DEFAULT_TARGET): string {
  if (SHIPPED_TARGETS.has(target)) return target
  throw new Error(`Rust target '${target}' has no desktop sidecars`)
}

export function isAppleTarget(target: string): boolean {
  return target.endsWith("apple-darwin")
}

export function executable(file: string): string {
  const suffix = process.platform === "win32" ? ".exe" : ""
  return file.endsWith(".exe") ? file : `${file}${suffix}`
}

export function sidecarPath(name: string, target: string): string {
  return executable(`${SIDECAR_DIR}/${name}-${target}`)
}

export function debugAppDir(cargoTargetDir: string | undefined, target: string): string {
  const root = cargoTargetDir || "src-tauri/target"
  return target === hostTarget() ? `${root}/debug` : `${root}/${target}/debug`
}
