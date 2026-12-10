import { fileURLToPath } from "node:url"
import { defineConfig } from "vite"
import desktopUiPlugin from "../../vite"
import { engineDevServer } from "../../script/vite-engine-proxy"

export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  publicDir: fileURLToPath(new URL("../../public", import.meta.url)),
  plugins: [desktopUiPlugin],
  build: {
    outDir: "dist",
    emptyOutDir: true,
    reportCompressedSize: false,
    chunkSizeWarningLimit: 4096,
  },
  preview: {
    port: 3333,
  },
  server: {
    host: "127.0.0.1",
    port: 3333,
    ...engineDevServer(process.env.ELLMGATE_ENGINE_PROXY_TARGET, process.env.ELLMGATE_ENGINE_PROXY_AUTHORIZATION),
  },
})
