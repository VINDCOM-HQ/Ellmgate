import { readFileSync } from "node:fs"
import desktopUiPlugin from "@ellmgate-ai/desktop-ui/vite"
import { defineConfig, type ServerOptions } from "vite"

const DEV_PORT = 1420
const HMR_PORT = 1421

const SEMVER =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?(\+[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$/
const RELEASE_FILE = new URL("../../release/version.json", import.meta.url)

function checkedVersion(value: unknown, source: string): string {
  if (typeof value === "string" && value.length <= 64 && SEMVER.test(value)) return value
  throw new Error(`${source} is not a SemVer 2.0.0 version: ${JSON.stringify(value)}`)
}

function desktopVersion(): string {
  const stamped = process.env.ELLMGATE_VERSION?.trim()
  if (stamped) return checkedVersion(stamped, "ELLMGATE_VERSION")
  const release: { product?: unknown } = JSON.parse(readFileSync(RELEASE_FILE, "utf8"))
  return checkedVersion(release.product, "release/version.json product")
}

function devServer(remoteHost: string | undefined): ServerOptions {
  return {
    port: DEV_PORT,
    strictPort: true,
    host: remoteHost || false,
    hmr: remoteHost ? { protocol: "ws", host: remoteHost, port: HMR_PORT } : undefined,
    watch: { ignored: ["**/src-tauri/**", "**/src/bindings.ts"] },
  }
}

export default defineConfig({
  plugins: [desktopUiPlugin],
  esbuild: { keepNames: true },
  publicDir: "./ui/public",
  clearScreen: false,
  define: {
    __APP_VERSION__: JSON.stringify(desktopVersion()),
    "import.meta.env.VITE_ELLMGATE_ENV": JSON.stringify(
      process.env.ELLMGATE_ENV === "development" && process.env.NODE_ENV !== "production"
        ? "development"
        : "production",
    ),
  },
  server: devServer(process.env.TAURI_DEV_HOST),
})
