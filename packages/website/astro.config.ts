import { defineConfig } from "astro/config"
import solidJs from "@astrojs/solid-js"
import tailwindcss from "@tailwindcss/vite"

export default defineConfig({
  site: "https://ellmgate.ai",
  output: "static",
  devToolbar: { enabled: false },
  server: { host: "0.0.0.0", port: 4400 },
  integrations: [solidJs()],
  vite: {
    plugins: [tailwindcss()],
  },
})
