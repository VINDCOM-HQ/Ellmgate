import { copyFileSync, existsSync, mkdirSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import adapter from "@sveltejs/adapter-node"
import { sveltekit } from "@sveltejs/kit/vite"
import tailwindcss from "@tailwindcss/vite"
import { defineConfig } from "vite"
import {
  enterpriseSvelteSourcePlugin,
  optionalEnterprisePluginFromEditions,
  readEnterpriseSvelteSpecifiers,
} from "@ellmgate-ai/util/vite-optional-enterprise"
import { threatFeedWorkerPlugin } from "./scripts/vite-threat-feed-worker.ts"
import { testClockGatePlugin } from "./scripts/vite-test-clock-gate.ts"
import { e2eWikiFixturePlugin } from "./scripts/vite-e2e-wiki-fixture.ts"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(__dirname, "../..")
const EDITIONS_PATH = path.join(REPO_ROOT, "editions.json")

function adminConsoleDotenvWatchPlugin(): import("vite").Plugin {
  return {
    name: "admin-console-dotenv-watch",
    configureServer(server) {
      for (const mode of ["development", "production"] as const) {
        for (const n of [".env", ".env.local", `.env.${mode}`, `.env.${mode}.local`]) {
          const p = path.join(__dirname, n)
          if (existsSync(p)) {
            server.watcher.add(path.resolve(p))
          }
        }
      }
      server.watcher.on("change", (file) => {
        const base = path.basename(file)
        if (!base.startsWith(".env")) return
        const fn = (globalThis as Record<string, unknown>).__ELLMGATE_OIDC_RESET
        if (typeof fn === "function") {
          ;(fn as () => void)()
        }
      })
    },
  }
}

const DEV_BOOT_READY_PATH = "/__ellmgate_dev_ready"
const DEV_BOOT_WARMUP_HEADER = "x-ellmgate-dev-warmup"
const DEV_BOOT_MARK_SRC = "/assets/branding/logo-mark-eg.png"

const DEV_BOOT_HOLDING_PAGE = `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Loading Admin Console…</title>
    <style>
      :root { color-scheme: dark light; }
      body {
        margin: 0; min-height: 100vh;
        display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 18px;
        background: #07111f; color: #9bb0c7;
        font-family: ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
        font-size: 13px; letter-spacing: 0.02em;
      }
      @media (prefers-color-scheme: light) { body { background: #eef3f7; color: #2b5c8a; } }
      .mark { position: relative; width: 76px; height: 76px; animation: breathe 2400ms ease-in-out infinite; }
      .mark img { display: block; width: 100%; height: 100%; object-fit: contain; }
      .sheen {
        position: absolute; inset: 0; overflow: hidden;
        -webkit-mask: url("${DEV_BOOT_MARK_SRC}") center / contain no-repeat;
        mask: url("${DEV_BOOT_MARK_SRC}") center / contain no-repeat;
      }
      .sheen::after {
        content: ""; position: absolute; left: 0; top: -25%; bottom: -25%; width: 50%;
        background: linear-gradient(90deg, rgba(255,255,255,0) 0%, rgba(255,255,255,.62) 50%, rgba(255,255,255,0) 100%);
        animation: sheen 2000ms ease-in-out infinite;
      }
      @keyframes breathe { 0%,100% { transform: scale(1); opacity: .92 } 50% { transform: scale(1.045); opacity: 1 } }
      @keyframes sheen { 0% { transform: translateX(-150%) skewX(-12deg) } 100% { transform: translateX(320%) skewX(-12deg) } }
      @media (prefers-reduced-motion: reduce) {
        .mark { animation: pulse 1.6s ease-in-out infinite; }
        .sheen { display: none; }
        @keyframes pulse { 0%,100% { opacity: .45 } 50% { opacity: 1 } }
      }
    </style>
  </head>
  <body>
    <div class="mark">
      <img src="${DEV_BOOT_MARK_SRC}" alt="" />
      <span class="sheen"></span>
    </div>
    <span role="status" aria-live="polite">Loading Admin Console…</span>
    <script>
      (function poll() {
        fetch("${DEV_BOOT_READY_PATH}")
          .then(function (r) { return r.json() })
          .then(function (s) { s && s.ready ? location.reload() : setTimeout(poll, 400) })
          .catch(function () { setTimeout(poll, 400) })
      })()
    </script>
  </body>
</html>
`

function adminConsoleDevBootPlugin(): import("vite").Plugin {
  const WARMUP_PATHS = ["/", "/login"]
  const READY_FALLBACK_MS = 60_000
  const NON_DOCUMENT_PREFIXES = ["/@", "/node_modules/", "/src/", "/.well-known/", "/assets/"]

  let ready = false

  return {
    name: "admin-console-dev-boot",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (req.url?.startsWith(DEV_BOOT_READY_PATH)) {
          res.setHeader("content-type", "application/json")
          res.setHeader("cache-control", "no-store")
          res.end(JSON.stringify({ ready }))
          return
        }

        if (ready || req.headers[DEV_BOOT_WARMUP_HEADER]) return next()
        if (req.method !== "GET") return next()

        const url = req.url ?? "/"
        if (NON_DOCUMENT_PREFIXES.some((prefix) => url.startsWith(prefix))) return next()

        const dest = req.headers["sec-fetch-dest"]
        const wantsDocument = dest ? dest === "document" : (req.headers.accept ?? "").includes("text/html")
        if (!wantsDocument) return next()

        res.statusCode = 200
        res.setHeader("content-type", "text/html; charset=utf-8")
        res.setHeader("cache-control", "no-store")
        res.end(DEV_BOOT_HOLDING_PAGE)
      })

      server.httpServer?.once("listening", () => {
        const address = server.httpServer?.address()
        if (!address || typeof address === "string") {
          ready = true
          return
        }

        const origin = `http://127.0.0.1:${address.port}`
        const fallback = setTimeout(() => {
          ready = true
        }, READY_FALLBACK_MS)

        void Promise.allSettled(
          WARMUP_PATHS.map((warmupPath) =>
            fetch(`${origin}${warmupPath}`, {
              redirect: "manual",
              headers: { [DEV_BOOT_WARMUP_HEADER]: "1" },
            }),
          ),
        ).then(() => {
          clearTimeout(fallback)
          ready = true
        })
      })
    },
  }
}

function pagefindVendorPlugin(packageDir: string): import("vite").Plugin {
  const source = path.join(packageDir, "src", "lib", "server", "vendor", "pagefind-1.5.2.js")
  return {
    name: "pagefind-vendor",
    apply: "build",
    writeBundle(options) {
      if (path.basename(options.dir ?? "") !== "server") return
      const targetDir = path.join(options.dir ?? "", "chunks", "vendor")
      mkdirSync(targetDir, { recursive: true })
      copyFileSync(source, path.join(targetDir, "pagefind-1.5.2.js"))
    },
  }
}

function kitOutDir(value: string | undefined): string {
  if (value === undefined || value.length === 0) return ".svelte-kit"
  if (!path.isAbsolute(value) || value.includes("\0"))
    throw new Error("ELLMGATE_SVELTEKIT_OUT_DIR must be an absolute path")
  return value
}

export default defineConfig({
  cacheDir: path.join(__dirname, "node_modules", ".cache", "admin-console-vite"),
  plugins: [
    optionalEnterprisePluginFromEditions(EDITIONS_PATH),
    e2eWikiFixturePlugin(),
    adminConsoleDevBootPlugin(),
    enterpriseSvelteSourcePlugin({
      editionsPath: EDITIONS_PATH,
      repoRoot: REPO_ROOT,
      cssFile: path.join(__dirname, "src", "app.css"),
    }),
    tailwindcss(),
    pagefindVendorPlugin(__dirname),
    sveltekit({
      adapter: adapter(),
      outDir: kitOutDir(process.env.ELLMGATE_SVELTEKIT_OUT_DIR),
      csrf: { trustedOrigins: ["*"] },
      csp: {
        directives: {
          "default-src": ["self"],
          "script-src": ["self"],
          "style-src": ["self", "unsafe-inline"],
          "img-src": ["self", "data:", "blob:"],
          "connect-src": ["self"],
          "frame-ancestors": ["none"],
          "form-action": ["self"],
          "base-uri": ["self"],
        },
      },
    }),
    adminConsoleDotenvWatchPlugin(),
    threatFeedWorkerPlugin(__dirname),
    testClockGatePlugin(),
  ],
  ssr: {
    noExternal: ["@ellmgate-ai/util", ...readEnterpriseSvelteSpecifiers(EDITIONS_PATH)],
  },
  server: {
    host: "0.0.0.0",
    port: 5000,
    strictPort: true,
    allowedHosts: true,
    warmup: {
      clientFiles: [
        "./src/app.css",
        "./src/routes/+layout.svelte",
        "./src/routes/+page.svelte",
        "./src/routes/login/+page.svelte",
      ],
      ssrFiles: [
        "./src/hooks.server.ts",
        "./src/routes/+layout.server.ts",
        "./src/routes/+layout.svelte",
        "./src/routes/+page.server.ts",
        "./src/routes/+page.svelte",
        "./src/routes/login/+page.svelte",
        "./src/routes/api/v1/sign-in-settings/+server.ts",
        "./src/routes/api/v1/device/bootstrap/+server.ts",
      ],
    },
  },
})
