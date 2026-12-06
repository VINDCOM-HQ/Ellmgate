import { describe, expect, it } from "bun:test"
import type { WebuiEnterpriseExtension } from "@vindcom/platform-core/enterprise-contracts/webui-extension"
import { createWebuiExtensionLoader } from "./enterprise-loader"

const extension: WebuiEnterpriseExtension = {
  routes: [],
  ComposerToolsSection: () => null,
  ComposerIndicator: () => null,
  sidebarLinks: [],
  toolPreferences: () => ({}),
}

describe("the WebUI Enterprise extension loader", () => {
  it("resolves null when the Enterprise module is absent", async () => {
    const load = createWebuiExtensionLoader(async () => {
      throw new Error("This module is part of the Enterprise edition and is not installed.")
    })
    expect(await load()).toBeNull()
  })

  it("imports the extension once and serves the cached module afterwards", async () => {
    let imports = 0
    const load = createWebuiExtensionLoader(async () => {
      imports += 1
      return extension
    })
    expect(await load()).toBe(extension)
    expect(await load()).toBe(extension)
    expect(imports).toBe(1)
  })

  it("retries after a failed import instead of caching the failure", async () => {
    let imports = 0
    const load = createWebuiExtensionLoader(async () => {
      imports += 1
      if (imports === 1) throw new Error("chunk failed to load")
      return extension
    })
    expect(await load()).toBeNull()
    expect(await load()).toBe(extension)
    expect(imports).toBe(2)
  })

  it("waits for a slow import instead of dropping the extension", async () => {
    const load = createWebuiExtensionLoader(async () => {
      await Bun.sleep(30)
      return extension
    })
    expect(await load()).toBe(extension)
  })
})
