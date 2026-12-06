import { plugin, type BunPlugin } from "bun"
import { readFile } from "node:fs/promises"
import { compile } from "svelte/compiler"

const SVELTE_COMPONENT = /\.svelte$/

export const svelteSsrPlugin: BunPlugin = {
  name: "admin-console-svelte-ssr",
  setup(build) {
    build.onLoad({ filter: SVELTE_COMPONENT }, async ({ path }) => {
      const source = await readFile(path, "utf8")
      const { js } = compile(source, { filename: path, generate: "server", dev: false })
      return { contents: js.code, loader: "js" }
    })
  },
}

let registered = false

export function registerSvelteSsr(): void {
  if (registered) return
  registered = true
  plugin(svelteSsrPlugin)
}
