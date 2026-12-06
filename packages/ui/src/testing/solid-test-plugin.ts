import { transformAsync } from "@babel/core"
import solidPreset from "babel-preset-solid"
import type { BunPlugin, Loader } from "bun"
import { SOLID_SERVER_BUILD_FILTER, browserBuildForServerBuild } from "./solid-browser-resolution"

const SOLID_SOURCE_FILTER = /\.[mc]?[jt]sx$/
const TYPESCRIPT_SOURCE = /\.[mc]?tsx$/

function parserPluginsFor(path: string): ("jsx" | "typescript")[] {
  return TYPESCRIPT_SOURCE.test(path) ? ["jsx", "typescript"] : ["jsx"]
}

function loaderFor(path: string): Loader {
  return TYPESCRIPT_SOURCE.test(path) ? "ts" : "js"
}

export async function compileSolidSource(source: string, path: string): Promise<string> {
  const result = await transformAsync(source, {
    filename: path,
    sourceFileName: path,
    presets: [[solidPreset, { generate: "dom", hydratable: false }]],
    parserOpts: { plugins: parserPluginsFor(path) },
    sourceMaps: "inline",
    ast: false,
    configFile: false,
    babelrc: false,
  })
  if (!result?.code) throw new Error(`Solid JSX compilation produced no output for ${path}`)
  return result.code
}

export const solidTestPlugin: BunPlugin = {
  name: "ellmgate-solid-test",
  setup(build) {
    build.onLoad({ filter: SOLID_SERVER_BUILD_FILTER }, async ({ path }) => ({
      contents: await Bun.file(browserBuildForServerBuild(path)).text(),
      loader: "js",
    }))
    build.onLoad({ filter: SOLID_SOURCE_FILTER }, async ({ path }) => ({
      contents: await compileSolidSource(await Bun.file(path).text(), path),
      loader: loaderFor(path),
    }))
  },
}
