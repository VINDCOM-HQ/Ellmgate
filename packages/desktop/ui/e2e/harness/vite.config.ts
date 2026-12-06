import { fileURLToPath } from "node:url"
import { defineConfig } from "vite"
import desktopUiPlugin from "../../vite"
import { engineDevServer } from "../../script/vite-engine-proxy"

export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  publicDir: fileURLToPath(new URL("../../public", import.meta.url)),
  plugins: [desktopUiPlugin],
  server: {
    host: "127.0.0.1",
    port: 3333,
    ...engineDevServer(process.env.ELLMGATE_ENGINE_PROXY_TARGET, process.env.ELLMGATE_ENGINE_PROXY_AUTHORIZATION),
  },
})
