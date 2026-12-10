import z from "zod"

export namespace ShadowAiCatalogue {
  export const SCHEMA_VERSION = 2
  export const SCHEMA_VERSIONS = [1, 2] as const
  export const MAX_ENTRIES = 1000
  export const MAX_CUSTOM_ENTRIES = 500
  export const CUSTOM_PREFIX = "custom."
  const MAX_TOKENS = 16

  export const Source = z.enum([
    "installed_app",
    "cli_tool",
    "local_model_server",
    "ide_extension",
    "browser_extension",
    "model_file",
    "sdk_package",
    "ai_agent",
    "mcp_server",
    "agent_plugin",
    "api_key",
  ])
  export type Source = z.infer<typeof Source>

  export const SCHEMA_1_SOURCES: ReadonlySet<Source> = new Set([
    "installed_app",
    "cli_tool",
    "local_model_server",
    "ide_extension",
    "browser_extension",
    "model_file",
    "sdk_package",
  ])

  export const ID_PREFIX: Readonly<Record<Source, string>> = {
    installed_app: "app",
    cli_tool: "cli",
    local_model_server: "server",
    ide_extension: "ide",
    browser_extension: "browser",
    model_file: "model",
    sdk_package: "sdk",
    ai_agent: "agent",
    mcp_server: "mcp",
    agent_plugin: "plugin",
    api_key: "key",
  }

  export const Id = z
    .string()
    .max(103)
    .regex(
      /^(custom\.)?(app|cli|server|ide|browser|model|sdk|agent|mcp|plugin|key)\.[a-z0-9][a-z0-9-]*\.[a-z0-9][a-z0-9-]*$/,
    )
  export type Id = z.infer<typeof Id>

  export function isCustomId(id: string): boolean {
    return id.startsWith(CUSTOM_PREFIX)
  }

  function sourcePrefixOf(id: string): string {
    return (isCustomId(id) ? id.slice(CUSTOM_PREFIX.length) : id).split(".")[0] ?? ""
  }

  export const UNCLASSIFIED_VENDOR = "unclassified"

  function vendorSegmentOf(id: string): string {
    return (isCustomId(id) ? id.slice(CUSTOM_PREFIX.length) : id).split(".")[1] ?? ""
  }

  export const Version = z.string().regex(/^\d{4}\.\d{1,2}\.\d{1,3}$/)

  export const Os = z.enum(["windows", "macos", "linux"])
  export type Os = z.infer<typeof Os>

  const DisplayToken = z
    .string()
    .min(1)
    .max(128)
    .regex(/^[A-Za-z0-9 ._+()-]+$/)
  const FileToken = z
    .string()
    .min(1)
    .max(128)
    .regex(/^[A-Za-z0-9._+-]+$/)
  const tokens = <T extends z.ZodType>(item: T) => z.array(item).max(MAX_TOKENS).default([])

  export const InstalledApp = z
    .strictObject({
      windowsDisplayNames: tokens(DisplayToken),
      windowsStartMenu: tokens(DisplayToken),
      macAppNames: tokens(DisplayToken),
      macBundleIds: tokens(FileToken),
      linuxDesktopIds: tokens(FileToken),
    })
    .refine(
      (value) =>
        value.windowsDisplayNames.length +
          value.windowsStartMenu.length +
          value.macAppNames.length +
          value.macBundleIds.length +
          value.linuxDesktopIds.length >
        0,
      "An installed app signature needs at least one name",
    )

  export const CliTool = z
    .strictObject({
      commands: tokens(z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/)),
      ghExtensions: tokens(z.string().regex(/^gh-[a-z0-9][a-z0-9-]{0,62}$/)),
    })
    .refine((value) => value.commands.length + value.ghExtensions.length > 0, "A CLI signature needs a command")

  export const ModelsFormat = z.enum(["ollamaTags", "openaiModels", "lmStudioModels"])
  export type ModelsFormat = z.infer<typeof ModelsFormat>

  const HttpPath = z.string().regex(/^\/[A-Za-z0-9/_.-]{0,127}$/)

  export const LocalModelServer = z.strictObject({
    ports: z.array(z.number().int().min(1024).max(65535)).min(1).max(8),
    probePath: HttpPath,
    requireKey: z
      .string()
      .regex(/^[A-Za-z0-9_]{1,64}$/)
      .optional(),
    versionKey: z
      .string()
      .regex(/^[A-Za-z0-9_]{1,64}$/)
      .optional(),
    ownedBy: tokens(FileToken),
    modelsPath: HttpPath.optional(),
    modelsFormat: ModelsFormat.optional(),
  })

  export const IdeExtension = z
    .strictObject({
      vscodeIds: tokens(z.string().regex(/^[a-z0-9][a-z0-9-]*\.[a-z0-9][a-z0-9-]*$/)),
      jetbrainsPlugins: tokens(FileToken),
    })
    .refine(
      (value) => value.vscodeIds.length + value.jetbrainsPlugins.length > 0,
      "An IDE extension signature needs an id",
    )

  export const BrowserExtension = z
    .strictObject({
      chromiumIds: tokens(z.string().regex(/^[a-p]{32}$/)),
      firefoxIds: tokens(z.string().regex(/^[A-Za-z0-9@._{}-]{1,128}$/)),
    })
    .refine(
      (value) => value.chromiumIds.length + value.firefoxIds.length > 0,
      "A browser extension signature needs an id",
    )

  export const StoreBase = z.enum(["home", "appData", "localAppData", "xdgData", "xdgCache"])
  export const StoreLayout = z.enum(["ollama", "huggingFace", "lmStudio", "flat"])

  export const ModelStore = z.strictObject({
    os: z.array(Os).min(1).max(3),
    base: StoreBase,
    path: z
      .array(
        z
          .string()
          .regex(/^[A-Za-z0-9._ -]{1,64}$/)
          .refine((segment) => segment !== ".." && segment !== "."),
      )
      .min(1)
      .max(6),
    layout: StoreLayout,
  })

  export const ModelFile = z.strictObject({
    stores: z.array(ModelStore).min(1).max(8),
  })

  const Command = z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/)
  const NpmName = z.string().regex(/^(@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]{0,127}$/)
  const PypiName = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/)

  export const SdkPackage = z
    .strictObject({
      npm: tokens(NpmName),
      pypi: tokens(PypiName),
    })
    .refine((value) => value.npm.length + value.pypi.length > 0, "An SDK signature needs a package")

  export const AgentAdapter = z.enum([
    "claude-code",
    "codex",
    "copilot-cli",
    "gemini-cli",
    "antigravity-cli",
    "grok-build",
    "devin",
    "claude-desktop",
  ])
  export type AgentAdapter = z.infer<typeof AgentAdapter>

  export const ConfigLocation = ModelStore.omit({ layout: true })

  export const Hostname = z
    .string()
    .max(253)
    .regex(/^(\*\.)?([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/)

  export const AiAgent = z
    .strictObject({
      commands: tokens(Command),
      configDirs: z.array(ConfigLocation).max(8).default([]),
      macBundleIds: tokens(FileToken),
      windowsDisplayNames: tokens(DisplayToken),
      adapter: AgentAdapter.optional(),
    })
    .refine(
      (value) =>
        value.commands.length + value.configDirs.length + value.macBundleIds.length + value.windowsDisplayNames.length >
        0,
      "An AI agent signature needs a command, a config folder or an app name",
    )

  export const McpServer = z
    .strictObject({
      npm: tokens(NpmName),
      pypi: tokens(PypiName),
      commands: tokens(Command),
      urlHosts: tokens(Hostname),
    })
    .refine(
      (value) => value.npm.length + value.pypi.length + value.commands.length + value.urlHosts.length > 0,
      "An MCP server signature needs a package, a command or a host",
    )

  export const PluginKind = z.enum(["plugin", "skill", "hook", "command", "agent", "rule"])

  export const AgentPlugin = z.strictObject({
    agents: z.array(AgentAdapter).min(1).max(8),
    kinds: z
      .array(PluginKind)
      .min(1)
      .max(6)
      .refine((kinds) => !kinds.includes("hook"), "Hooks are reported per agent and cannot be catalogued by name"),
    names: z.array(FileToken).min(1).max(MAX_TOKENS),
  })

  export const AI_KEY_KINDS = [
    "openai_key",
    "openai_admin_key",
    "anthropic_key",
    "openai_key_legacy",
    "huggingface_token",
    "groq_key",
    "replicate_token",
    "cohere_key",
  ] as const
  export const AiKeyKind = z.enum(AI_KEY_KINDS)

  export const ApiKey = z.strictObject({
    secretKinds: z.array(AiKeyKind).min(1).max(MAX_TOKENS),
  })

  export const ControlAction = z.enum([
    "govern",
    "remove_config",
    "terminate",
    "block_lan",
    "block_local",
    "export_only",
  ])
  export type ControlAction = z.infer<typeof ControlAction>

  export const CONTROL_SOURCES: Readonly<Record<ControlAction, ReadonlySet<Source> | "any">> = {
    govern: new Set(["ai_agent"]),
    remove_config: new Set(["mcp_server", "agent_plugin"]),
    terminate: new Set(["installed_app", "cli_tool", "ai_agent", "local_model_server"]),
    block_lan: new Set(["local_model_server"]),
    block_local: new Set(["local_model_server"]),
    export_only: "any",
  }

  export const Control = z.strictObject({
    action: ControlAction,
    os: z.array(Os).min(1).max(3),
  })
  export type Control = z.infer<typeof Control>

  export const Exports = z
    .strictObject({
      hostnames: tokens(Hostname),
      windowsExeNames: tokens(z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._+ -]{0,123}\.exe$/i)),
      macTeamIds: tokens(z.string().regex(/^[A-Z0-9]{10}$/)),
      macSigningIds: tokens(FileToken),
    })
    .refine(
      (value) =>
        value.hostnames.length + value.windowsExeNames.length + value.macTeamIds.length + value.macSigningIds.length >
        0,
      "Exports need at least one identifier",
    )
  export type Exports = z.infer<typeof Exports>

  export const ATTESTED_FIELDS = [
    "macBundleIds",
    "linuxDesktopIds",
    "jetbrainsPlugins",
    "chromiumIds",
    "firefoxIds",
    "configDirs",
    "urlHosts",
  ] as const

  export const Provenance = z.strictObject({
    field: z.string().regex(/^[a-z][A-Za-z]{0,31}$/),
    url: z
      .string()
      .max(512)
      .regex(/^https:\/\/[a-z0-9.-]+(\/[!-~]*)?$/),
    checked: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  })
  export type Provenance = z.infer<typeof Provenance>

  const Common = {
    id: Id,
    name: z.string().min(1).max(128),
    vendor: z.string().min(1).max(128),
    provenance: z.array(Provenance).max(16).default([]),
    controls: z.array(Control).max(8).default([]),
    exports: Exports.optional(),
  }

  function present(value: unknown): boolean {
    return Array.isArray(value) ? value.length > 0 : value !== undefined
  }

  export const Entry = z
    .discriminatedUnion("source", [
      z.strictObject({ ...Common, source: z.literal("installed_app"), match: InstalledApp }),
      z.strictObject({ ...Common, source: z.literal("cli_tool"), match: CliTool }),
      z.strictObject({ ...Common, source: z.literal("local_model_server"), match: LocalModelServer }),
      z.strictObject({ ...Common, source: z.literal("ide_extension"), match: IdeExtension }),
      z.strictObject({ ...Common, source: z.literal("browser_extension"), match: BrowserExtension }),
      z.strictObject({ ...Common, source: z.literal("model_file"), match: ModelFile }),
      z.strictObject({ ...Common, source: z.literal("sdk_package"), match: SdkPackage }),
      z.strictObject({ ...Common, source: z.literal("ai_agent"), match: AiAgent }),
      z.strictObject({ ...Common, source: z.literal("mcp_server"), match: McpServer }),
      z.strictObject({ ...Common, source: z.literal("agent_plugin"), match: AgentPlugin }),
      z.strictObject({ ...Common, source: z.literal("api_key"), match: ApiKey }),
    ])
    .superRefine((entry, context) => {
      if (sourcePrefixOf(entry.id) !== ID_PREFIX[entry.source])
        context.addIssue({ code: "custom", path: ["id"], message: "The id prefix must name the entry's source" })
      if (vendorSegmentOf(entry.id) === UNCLASSIFIED_VENDOR)
        context.addIssue({ code: "custom", path: ["id"], message: "The unclassified vendor is reserved for findings" })
      for (const [index, control] of entry.controls.entries()) {
        const allowed = CONTROL_SOURCES[control.action]
        if (allowed !== "any" && !allowed.has(entry.source))
          context.addIssue({
            code: "custom",
            path: ["controls", index, "action"],
            message: `${control.action} does not apply to ${entry.source}`,
          })
        if (control.action === "govern" && (entry.source !== "ai_agent" || entry.match.adapter === undefined))
          context.addIssue({
            code: "custom",
            path: ["controls", index, "action"],
            message: "Only an agent with a known adapter can be governed",
          })
      }
      const fields = new Map<string, unknown>(Object.entries(entry.match))
      for (const [index, item] of entry.provenance.entries()) {
        if (!present(fields.get(item.field)))
          context.addIssue({
            code: "custom",
            path: ["provenance", index, "field"],
            message: `Provenance names ${item.field}, which this entry does not match on`,
          })
      }
      for (const field of ATTESTED_FIELDS) {
        if (present(fields.get(field)) && !entry.provenance.some((item) => item.field === field))
          context.addIssue({ code: "custom", path: ["provenance"], message: `${field} needs a recorded source` })
      }
    })
  export type Entry = z.infer<typeof Entry>

  export const CustomEntry = Entry.refine((entry) => isCustomId(entry.id), {
    message: `A custom entry id must start with ${CUSTOM_PREFIX}`,
    path: ["id"],
  })
  export type CustomEntry = z.infer<typeof CustomEntry>

  function usesSchema2(entry: Entry): boolean {
    return !SCHEMA_1_SOURCES.has(entry.source) || entry.controls.length > 0 || entry.exports !== undefined
  }

  export const Catalogue = z
    .strictObject({
      schemaVersion: z.union([z.literal(1), z.literal(2)]),
      catalogueVersion: Version,
      entries: z.array(Entry).min(1).max(MAX_ENTRIES),
    })
    .superRefine((catalogue, context) => {
      const seen = new Set<string>()
      for (const [index, entry] of catalogue.entries.entries()) {
        if (seen.has(entry.id))
          context.addIssue({ code: "custom", path: ["entries", index, "id"], message: `Duplicate id ${entry.id}` })
        seen.add(entry.id)
        if (catalogue.schemaVersion === 1 && usesSchema2(entry))
          context.addIssue({
            code: "custom",
            path: ["entries", index],
            message: `${entry.id} uses schema 2 features in a schema 1 catalogue`,
          })
      }
    })
  export type Catalogue = z.infer<typeof Catalogue>
}
