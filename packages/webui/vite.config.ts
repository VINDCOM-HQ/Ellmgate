import tailwindcss from "@tailwindcss/vite"
import { fileURLToPath } from "node:url"
import { defineConfig, loadEnv, type Plugin } from "vite"
import solidPlugin from "vite-plugin-solid"
import {
  enterpriseTailwindSourcePlugin,
  optionalEnterprisePluginFromEditions,
} from "@ellmgate-ai/util/vite-optional-enterprise"
import { WebuiCsp } from "./src/config/content-security-policy"
import { WebuiRuntimeConfig } from "./deploy/runtime-config"

const EDITIONS_PATH = fileURLToPath(new URL("../../editions.json", import.meta.url))
const REPO_ROOT = fileURLToPath(new URL("../..", import.meta.url))

const BUILD_ENV_PREFIXES = ["VITE_", "ELLMGATE_WEBUI_"]

function productionContentSecurityPolicy(): Plugin {
  const resolved: { env: WebuiCsp.BuildEnv } = { env: {} }
  return {
    name: "ellmgate-webui-production-csp",
    apply: "build",
    configResolved(config) {
      const envDir = typeof config.envDir === "string" ? config.envDir : config.root
      resolved.env = loadEnv(config.mode, envDir, BUILD_ENV_PREFIXES)
    },
    transformIndexHtml: {
      order: "pre",
      handler: (html) => WebuiCsp.withMetaPolicy(html, resolved.env),
    },
  }
}

const RUNTIME_CONFIG_PATH = "/runtime-config.js"

function runtimeConfigDevServer(): Plugin {
  const resolved: { env: WebuiCsp.BuildEnv } = { env: {} }
  return {
    name: "ellmgate-webui-runtime-config",
    apply: "serve",
    configResolved(config) {
      const envDir = typeof config.envDir === "string" ? config.envDir : config.root
      resolved.env = loadEnv(config.mode, envDir, BUILD_ENV_PREFIXES)
    },
    configureServer(server) {
      server.middlewares.use(RUNTIME_CONFIG_PATH, (_request, response) => {
        response.setHeader("content-type", "text/javascript; charset=utf-8")
        response.setHeader("cache-control", "no-store")
        response.end(WebuiRuntimeConfig.script(WebuiRuntimeConfig.developmentValues(resolved.env)))
      })
    },
  }
}

export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  plugins: [
    optionalEnterprisePluginFromEditions(EDITIONS_PATH),
    enterpriseTailwindSourcePlugin({
      editionsPath: EDITIONS_PATH,
      repoRoot: REPO_ROOT,
      cssFile: fileURLToPath(new URL("./src/index.css", import.meta.url)),
      surface: "webui",
    }),
    tailwindcss(),
    solidPlugin(),
    productionContentSecurityPolicy(),
    runtimeConfigDevServer(),
  ],
  server: {
    host: "0.0.0.0",
    port: 4455,
    strictPort: true,
    allowedHosts: ["localhost", "127.0.0.1"],
  },
  build: {
    target: "esnext",
  },
})
