import z from "zod"
import { ManagedConfigV2 } from "./managed-config-v2"
import { HouseClient } from "../http/client-header"
import type { LoggingSettings } from "../schemas/logging-settings"

export namespace WebuiBootstrap {
  const WEBUI_LABEL: HouseClient.Component = HouseClient.Component.enum.webui

  export function isWebuiClientLabel(header: string | null | undefined): boolean {
    if (!header) return false
    const component = header.split("/")[0]?.split(";")[0]?.trim().toLowerCase()
    return component === WEBUI_LABEL
  }

  const WEBUI_APP: ManagedConfigV2.ClientApp = "webui"

  export const PERSONA_STUB_PROMPT = "The gateway applies this persona's prompt."

  const StoredDefaultAgents = z.object({ defaultAgents: ManagedConfigV2.DefaultAgents })

  type StartingAgent = { readonly name: string; readonly persona: ManagedConfigV2.Persona | undefined }

  function personaStub(persona: ManagedConfigV2.Persona): ManagedConfigV2.Persona {
    return {
      name: persona.name,
      role: persona.role,
      prompt: PERSONA_STUB_PROMPT,
      modelStrategy: "inherit",
      routingRules: [],
      permissions: [],
    }
  }

  function startingAgent(config: ManagedConfigV2.Body, name: string): StartingAgent | undefined {
    const persona = config.personas.find((entry) => entry.name === name)
    if (persona) return persona.role !== "subagent" && persona.hidden !== true ? { name, persona } : undefined
    const builtIn = (ManagedConfigV2.BuiltInPrimaryAgents as readonly string[]).includes(name)
    return builtIn && !config.disabledNativeAgents.includes(name) ? { name, persona: undefined } : undefined
  }

  function webuiStartingAgent(config: ManagedConfigV2.Body): StartingAgent | undefined {
    const candidates = [config.defaultAgents[WEBUI_APP], config.defaultAgents.fallback]
    return candidates
      .filter((name): name is string => name !== undefined)
      .map((name) => startingAgent(config, name))
      .find((agent) => agent !== undefined)
  }

  export function defaultAgent(config: unknown): string | undefined {
    const parsed = StoredDefaultAgents.safeParse(config)
    return parsed.success ? parsed.data.defaultAgents[WEBUI_APP] : undefined
  }

  function projectConfig(
    config: ManagedConfigV2.Body,
    logging: LoggingSettings.LevelOnly | undefined,
  ): ManagedConfigV2.Body {
    const starting = webuiStartingAgent(config)
    return {
      formatVersion: config.formatVersion,
      version: config.version,
      toolPermissions: [],
      approvedModels: [],
      providerDefaults: [],
      enabledProviders: [],
      personas: starting?.persona ? [personaStub(starting.persona)] : [],
      defaultAgents: starting ? { [WEBUI_APP]: starting.name } : {},
      disabledNativeAgents: [],
      mcpServers: [],
      declarativePlugins: [],
      managedSkills: config.managedSkills.map((skill) => ({
        name: skill.name,
        description: skill.description,
        content: "",
      })),
      commands: [],
      usageLimits: [],
      modelPricing: {},
      ...(config.webSearch ? { webSearch: config.webSearch } : {}),
      ...(logging ? { logging: { ...logging } } : {}),
      extensions: config.extensions,
    }
  }

  export function project(
    body: ManagedConfigV2.BootstrapBody,
    logging?: LoggingSettings.LevelOnly,
  ): ManagedConfigV2.BootstrapBody {
    return { tenant: body.tenant, user: body.user, config: projectConfig(body.config, logging) }
  }
}
