import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "bun:test"

const SRC_DIR = join(import.meta.dir, "..")
const PROMPT_SEND_SOURCE = readFileSync(join(import.meta.dir, "use-prompt-send.ts"), "utf8")
const CATALOGUE_SOURCE = readFileSync(join(import.meta.dir, "use-composer-catalogue.ts"), "utf8")

function productionSources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return productionSources(path)
    if (!/\.tsx?$/.test(entry.name) || /\.test\.tsx?$/.test(entry.name)) return []
    return [path]
  })
}

describe("stored MCP and plugin selections", () => {
  it("are never read by production code", () => {
    const offenders = productionSources(SRC_DIR).filter((file) => {
      const source = readFileSync(file, "utf8")
      return source.includes("composer:mcp") || source.includes("composer:plugins")
    })
    expect(offenders).toEqual([])
  })

  it("do not feed the send path", () => {
    for (const source of [PROMPT_SEND_SOURCE, CATALOGUE_SOURCE]) {
      expect(source).not.toMatch(/readGlobal(Mcp|Plugin)Selection|selected(Mcp|Plugin)(Server)?Names/)
    }
  })

  it("leave MCP and plugin names to mentions and slash commands at send time", () => {
    expect(CATALOGUE_SOURCE).not.toContain("mcp_names")
    expect(CATALOGUE_SOURCE).not.toContain("declarative_plugin_names")
    expect(PROMPT_SEND_SOURCE).toContain("resolveMcpNamesForSend(promptText, selectableMcpServerNames())")
    expect(PROMPT_SEND_SOURCE).toContain("pluginSlash ? [pluginSlash.pluginName] : []")
  })
})
