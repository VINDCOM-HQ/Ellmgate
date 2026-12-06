import { afterEach, describe, expect, it } from "bun:test"
import z from "zod"
import { ManagedConfigV2 } from "@vindcom/platform-core/config/managed-config-v2"
import { WebuiBootstrap } from "@vindcom/platform-core/config/managed-config-webui"
import { managedSkillsFromBootstrapConfig, webSearchPolicyFromBootstrapConfig } from "@/utils/composer-prompt-extras"
import { createEnterpriseConfigStore } from "@/context/enterprise-config"
import { enterpriseStateOf, fetchBootstrap } from "./bootstrap-reply"
import { managedClientLogLevel, setManagedClientLogLevel } from "@/utils/client-log"
import { BootstrapRefusal, bootstrapFailureOf, summariseBootstrapFailure } from "./bootstrap-failure"

const FIXTURE = new URL("../../../engine-config-rs/fixtures/managed-config.v2.json", import.meta.url)
const CONSOLE = "https://console.corp.example"
const TOKENS = { accessToken: "access.token", idToken: "id.token", expiresAt: Date.now() + 3_600_000 }
const realFetch = globalThis.fetch

async function fullBootstrap(): Promise<ManagedConfigV2.BootstrapBody> {
  const raw = z.record(z.string(), z.unknown()).parse(JSON.parse(await Bun.file(FIXTURE).text()))
  const parsed = ManagedConfigV2.parse(raw)
  if (!parsed.success) throw new Error("fixture must parse")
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
    config: {
      ...parsed.data,
      networkProxy: {
        url: "http://proxy.corp.example:8080",
        bypass: [],
        credentials: { username: "u", password: "p" },
      },
    },
  }
}

function replyWith(status: number, body: unknown): string[] {
  const seen: string[] = []
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      seen.push(new Headers(init?.headers).get("x-ellmgate-client") ?? "")
      return Response.json(body, { status })
    },
    { preconnect: realFetch.preconnect },
  )
  return seen
}

afterEach(() => {
  globalThis.fetch = realFetch
  setManagedClientLogLevel(undefined)
})

describe("WebUI bootstrap reply", () => {
  it("applies the log level the bootstrap delivers and clears it when none is delivered", async () => {
    const full = await fullBootstrap()
    replyWith(200, WebuiBootstrap.project(full, { level: "debug" }))
    await fetchBootstrap(CONSOLE, "bearer")
    expect(managedClientLogLevel()).toBe("debug")
    replyWith(200, WebuiBootstrap.project(full))
    await fetchBootstrap(CONSOLE, "bearer")
    expect(managedClientLogLevel()).toBeUndefined()
  })

  it("applies a delivered debug end so debug reverts to info after it", async () => {
    const full = await fullBootstrap()
    const until = "2099-01-01T00:00:00.000Z"
    replyWith(200, WebuiBootstrap.project(full, { level: "debug", debugUntil: until }))
    await fetchBootstrap(CONSOLE, "bearer")
    expect(managedClientLogLevel()).toBe("debug")
    expect(managedClientLogLevel(Date.parse(until))).toBe("info")
  })

  it("keeps the pre-sign-in level when the bootstrap is refused", async () => {
    replyWith(403, { error: { code: "forbidden", message: "no" } })
    await expect(fetchBootstrap(CONSOLE, "bearer")).rejects.toBeDefined()
    expect(managedClientLogLevel()).toBeUndefined()
  })

  it("boots from the minimised WebUI bootstrap", async () => {
    const full = await fullBootstrap()
    const labels = replyWith(200, WebuiBootstrap.project(full))
    const data = await fetchBootstrap(CONSOLE, "bearer")
    const state = enterpriseStateOf(CONSOLE, TOKENS, data)
    const store = createEnterpriseConfigStore(state)

    expect(labels[0]?.startsWith("webui/")).toBe(true)
    expect(store.state.user.email).toBe("ada@corp.example")
    expect(store.state.user.displayName).toBe("Ada Lovelace")
    expect(store.state.tenant.idpDirectoryId).toBe("dir-1")
    expect(store.state.configVersion).toBe(full.config.version)
    expect(managedSkillsFromBootstrapConfig(store.state.config)).toEqual(
      full.config.managedSkills.map((skill) => ({ name: skill.name, description: skill.description })),
    )
    expect(webSearchPolicyFromBootstrapConfig(store.state.config)).toEqual({
      enabled: full.config.webSearch?.enabled ?? false,
    })
    expect(JSON.stringify(store.state.config)).not.toContain("password")
  })

  it("still boots from a full agent bootstrap from an older console", async () => {
    replyWith(200, await fullBootstrap())
    const data = await fetchBootstrap(CONSOLE, "bearer")
    expect(data.user.email).toBe("ada@corp.example")
  })

  it("refuses a reply that breaks the device API contract", async () => {
    const full = await fullBootstrap()
    replyWith(200, { ...full, config: { ...full.config, formatVersion: 1 } })
    await expect(fetchBootstrap(CONSOLE, "bearer")).rejects.toThrow("did not match the device API contract")
  })

  it("surfaces a house refusal as a typed refusal with its closed code", async () => {
    replyWith(403, { error: { code: "enrolled_device_required", message: "server detail", status: 403 } })
    const error = await fetchBootstrap(CONSOLE, "bearer").catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(BootstrapRefusal)
    const failure = bootstrapFailureOf(error)
    expect(failure).toEqual({ status: 403, code: "enrolled_device_required", unreachable: false })
    const summary = summariseBootstrapFailure(failure)
    expect(summary.headline).toBe("Enrolled device required")
    expect(JSON.stringify(summary)).not.toContain("server detail")
  })

  it("keeps the status of a refusal whose code is outside the closed vocabulary", async () => {
    replyWith(403, { error: { code: "account_disabled", message: "Disabled", status: 403 } })
    const failure = bootstrapFailureOf(await fetchBootstrap(CONSOLE, "bearer").catch((caught: unknown) => caught))
    expect(failure).toEqual({ status: 403, code: null, unreachable: false })
    expect(summariseBootstrapFailure(failure).headline).toBe("Not authorised")
  })

  it("reads a console that never answers as unreachable", async () => {
    globalThis.fetch = Object.assign(
      async () => {
        throw new TypeError("Failed to fetch")
      },
      { preconnect: realFetch.preconnect },
    )
    const failure = bootstrapFailureOf(await fetchBootstrap(CONSOLE, "bearer").catch((caught: unknown) => caught))
    expect(failure).toEqual({ status: null, code: null, unreachable: true })
    expect(summariseBootstrapFailure(failure).headline).toBe("Can't reach the Admin Console")
  })
})
