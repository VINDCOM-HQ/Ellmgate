import { describe, expect, it } from "bun:test"
import z from "zod"
import { ManagedConfigV2 } from "./managed-config-v2"
import { WebuiBootstrap } from "./managed-config-webui"

const FIXTURE = new URL("../../../engine-config-rs/fixtures/managed-config.v2.json", import.meta.url)
const PROXY_PASSWORD = "proxy-pass-7f3a9c"
const PROXY_USERNAME = "proxy-user-41b2"
const PLUGIN_SECRET = "plugin-secret-c0ffee"
const SKILL_CONTENT = "Internal skill instructions 9d1e"

async function fullConfig(): Promise<ManagedConfigV2.Body> {
  const raw = z.record(z.string(), z.unknown()).parse(JSON.parse(await Bun.file(FIXTURE).text()))
  const parsed = ManagedConfigV2.parse(raw)
  if (!parsed.success) throw new Error("fixture must parse")
  const config = parsed.data
  return {
    ...config,
    networkProxy: {
      url: "http://proxy.corp.example:8080",
      bypass: ["*.corp.example"],
      credentials: { username: PROXY_USERNAME, password: PROXY_PASSWORD },
      shareCredentialsWithTools: true,
    },
    logging: { level: "warn", components: { engine: "debug", netproxy: "error" } },
    declarativePlugins: config.declarativePlugins.map((plugin) => ({ ...plugin, secrets: { token: PLUGIN_SECRET } })),
    managedSkills: config.managedSkills.map((skill) => ({ ...skill, content: SKILL_CONTENT })),
  }
}

async function fullBootstrap(): Promise<ManagedConfigV2.BootstrapBody> {
  return {
    tenant: {
      id: "tenant-1",
      name: "Corp",
      enabled: true,
      idpDirectoryId: "dir-1",
      configTtlHours: 72,
      configSigningPublicKey: { kid: "k1_AAAAAAAAAAAAAAAA", publicKey: "A".repeat(43) },
      agentIdleTimeoutMinutes: 30,
      agentAbsoluteTimeoutHours: 12,
      agentSessionAssurance: "unknown",
    },
    user: {
      id: "user-1",
      entraObjectId: "oid-1",
      email: "ada@corp.example",
      displayName: "Ada Lovelace",
      enabled: true,
      roles: [{ id: "role-1", name: "Engineers" }],
    },
    config: await fullConfig(),
  }
}

const ENGINE_ONLY_KEYS = [
  "networkProxy",
  "trustedCaCertificates",
  "sandbox",
  "security",
  "advisor",
  "agentsMd",
  "sessionExports",
  "memory",
  "memoryPolicy",
  "gateway",
  "effortPolicy",
  "licenseBlockedReason",
] as const

const ENGINE_LOGGING_KEYS = ["components"] as const

describe("WebuiBootstrap.project", () => {
  it("drops every credential and engine-only section", async () => {
    const projected = WebuiBootstrap.project(await fullBootstrap())
    const serialised = JSON.stringify(projected)
    for (const leaked of [PROXY_PASSWORD, PROXY_USERNAME, PLUGIN_SECRET, SKILL_CONTENT, "BEGIN CERTIFICATE"]) {
      expect(serialised).not.toContain(leaked)
    }
    expect(serialised).not.toContain('"password"')
    expect(serialised).not.toContain('"credentials"')
    expect(serialised).not.toContain('"secrets"')
    for (const key of ENGINE_ONLY_KEYS) expect(Object.hasOwn(projected.config, key)).toBe(false)
  })

  it("empties the engine policy lists the WebUI never reads", async () => {
    const { config } = WebuiBootstrap.project(await fullBootstrap())
    expect(config.toolPermissions).toEqual([])
    expect(config.approvedModels).toEqual([])
    expect(config.providerDefaults).toEqual([])
    expect(config.enabledProviders).toEqual([])
    expect(config.disabledNativeAgents).toEqual([])
    expect(config.mcpServers).toEqual([])
    expect(config.declarativePlugins).toEqual([])
    expect(config.commands).toEqual([])
    expect(config.usageLimits).toEqual([])
    expect(config.modelPricing).toEqual({})
  })

  it("keeps what the WebUI reads", async () => {
    const full = await fullBootstrap()
    const projected = WebuiBootstrap.project(full)
    expect(projected.tenant).toEqual(full.tenant)
    expect(projected.user).toEqual(full.user)
    expect(projected.config.formatVersion).toBe(ManagedConfigV2.FORMAT_VERSION)
    expect(projected.config.version).toBe(full.config.version)
    expect(projected.config.webSearch).toEqual(full.config.webSearch)
    expect(projected.config.extensions).toEqual(full.config.extensions)
    expect(projected.config.managedSkills).toEqual(
      full.config.managedSkills.map((skill) => ({ name: skill.name, description: skill.description, content: "" })),
    )
  })

  it("still satisfies the strict bootstrap contract", async () => {
    const projected = WebuiBootstrap.project(await fullBootstrap())
    const parsed = ManagedConfigV2.parseBootstrap(JSON.parse(JSON.stringify(projected)))
    expect(parsed.success).toBe(true)
  })

  it("leaves the input untouched", async () => {
    const full = await fullBootstrap()
    const before = JSON.stringify(full)
    WebuiBootstrap.project(full)
    expect(JSON.stringify(full)).toBe(before)
  })

  it("drops the engine logging block and carries only the WebUI level it is given", async () => {
    const full = await fullBootstrap()
    expect(Object.hasOwn(WebuiBootstrap.project(full).config, "logging")).toBe(false)
    const projected = WebuiBootstrap.project(full, { level: "error" })
    expect(projected.config.logging).toEqual({ level: "error" })
    for (const key of ENGINE_LOGGING_KEYS) expect(Object.hasOwn(projected.config.logging ?? {}, key)).toBe(false)
    expect(ManagedConfigV2.parseBootstrap(JSON.parse(JSON.stringify(projected))).success).toBe(true)
  })

  it("omits web search when the console sends none", async () => {
    const full = await fullBootstrap()
    const { webSearch: _dropped, ...rest } = full.config
    const projected = WebuiBootstrap.project({ ...full, config: rest })
    expect(Object.hasOwn(projected.config, "webSearch")).toBe(false)
  })
})

describe("WebuiBootstrap.isWebuiClientLabel", () => {
  it("recognises only the webui component label", () => {
    expect(WebuiBootstrap.isWebuiClientLabel("webui/2026.11.0; api=1; rev=3")).toBe(true)
    expect(WebuiBootstrap.isWebuiClientLabel(" WebUI/1.0 ")).toBe(true)
    expect(WebuiBootstrap.isWebuiClientLabel("tui/2026.11.0; api=1; rev=3")).toBe(false)
    expect(WebuiBootstrap.isWebuiClientLabel("engine/1.0")).toBe(false)
    expect(WebuiBootstrap.isWebuiClientLabel("webuix/1.0")).toBe(false)
    expect(WebuiBootstrap.isWebuiClientLabel("")).toBe(false)
    expect(WebuiBootstrap.isWebuiClientLabel(null)).toBe(false)
  })
})

describe("WebuiBootstrap default agent", () => {
  async function projectedWith(change: Partial<ManagedConfigV2.Body>) {
    const full = await fullBootstrap()
    return WebuiBootstrap.project({ ...full, config: { ...full.config, ...change } }).config
  }

  it("sends only the agent the WebUI starts on, as a persona stub without its prompt or permissions", async () => {
    const config = await projectedWith({ defaultAgents: { webui: "reviewer", tui: "build", fallback: "build" } })
    expect(config.defaultAgents).toEqual({ webui: "reviewer" })
    expect(config.personas).toEqual([
      {
        name: "reviewer",
        role: "primary",
        prompt: WebuiBootstrap.PERSONA_STUB_PROMPT,
        modelStrategy: "inherit",
        routingRules: [],
        permissions: [],
      },
    ])
    expect(WebuiBootstrap.defaultAgent(config)).toBe("reviewer")
    const full = await fullBootstrap()
    const prompt = full.config.personas.find((persona) => persona.name === "reviewer")?.prompt ?? ""
    expect(prompt.length).toBeGreaterThan(0)
    expect(JSON.stringify(config)).not.toContain(prompt)
  })

  it("falls back to the organisation default the console resolved when the WebUI has none", async () => {
    const config = await projectedWith({ defaultAgents: { desktop: "reviewer", fallback: "helper" } })
    expect(config.defaultAgents).toEqual({ webui: "helper" })
    expect(config.personas.map((persona) => persona.name)).toEqual(["helper"])
  })

  it("skips a default the WebUI cannot start on, as the engine does", async () => {
    const hidden = await projectedWith({ defaultAgents: { webui: "researcher", fallback: "reviewer" } })
    expect(hidden.defaultAgents).toEqual({ webui: "reviewer" })
    const switchedOff = await projectedWith({ defaultAgents: { webui: "plan" } })
    expect(switchedOff.defaultAgents).toEqual({})
    expect(switchedOff.personas).toEqual([])
  })

  it("names an enabled built-in agent without sending a persona for it", async () => {
    const config = await projectedWith({ defaultAgents: { fallback: "build" } })
    expect(config.defaultAgents).toEqual({ webui: "build" })
    expect(config.personas).toEqual([])
  })

  it("keeps the projected body within the strict bootstrap contract whatever the default is", async () => {
    for (const defaultAgents of [{ webui: "reviewer" }, { fallback: "helper" }, { fallback: "build" }, {}]) {
      const full = await fullBootstrap()
      const projected = WebuiBootstrap.project({ ...full, config: { ...full.config, defaultAgents } })
      expect(ManagedConfigV2.parseBootstrap(JSON.parse(JSON.stringify(projected))).success).toBe(true)
    }
  })

  it("reads no default from a config that carries none or a malformed one", () => {
    expect(WebuiBootstrap.defaultAgent({})).toBeUndefined()
    expect(WebuiBootstrap.defaultAgent({ defaultAgents: { webui: 7 } })).toBeUndefined()
    expect(WebuiBootstrap.defaultAgent(null)).toBeUndefined()
  })
})
