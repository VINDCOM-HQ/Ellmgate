import z from "zod"

export namespace PolicyControlContract {
  const Id = z.string().regex(/^[a-z_]+$/)

  export const KINDS = ["tool_off", "allow_list", "capability_deny", "capability_ask", "path_deny", "bundle"] as const
  export const Kind = z.enum(KINDS)
  export type Kind = z.infer<typeof Kind>

  export const GROUPS = ["execution", "files", "network", "system"] as const
  export const Group = z.enum(GROUPS)

  export const PARAM_KINDS = ["trusted_programs", "tool_names", "sensitive_file_groups"] as const

  export const SURFACE_IDS = ["engine", "gateway"] as const
  export const SurfaceId = z.enum(SURFACE_IDS)
  export type SurfaceId = z.infer<typeof SurfaceId>

  export const Surface = z.strictObject({
    id: SurfaceId,
    label: z.string().min(1),
    description: z.string().min(1),
  })
  export type Surface = z.infer<typeof Surface>

  export const ParamDefinition = z.strictObject({
    id: z.string().regex(/^[a-zA-Z]+$/),
    kind: z.enum(PARAM_KINDS),
    label: z.string().min(1),
    description: z.string().min(1),
  })
  export type ParamDefinition = z.infer<typeof ParamDefinition>

  export const Control = z.strictObject({
    id: Id,
    version: z.number().int().min(1),
    label: z.string().min(1),
    group: Group,
    surfaces: z.array(SurfaceId).min(1),
    kind: Kind,
    action: z.enum(["deny", "ask"]),
    capabilities: z.array(Id),
    classes: z.array(Id),
    tools: z.array(z.string().min(1)),
    includes: z.array(Id),
    params: z.array(z.string().min(1)),
    description: z.string().min(1),
    covers: z.array(z.string().min(1)).min(1),
  })
  export type Control = z.infer<typeof Control>

  export const Closure = z.strictObject({
    denied: z.array(Id).min(1),
    approval: z.array(Id),
    allowed: z.array(Id),
    conditional: z.array(z.strictObject({ class: Id, allowedWhen: z.string().min(1) })),
    description: z.string().min(1),
  })
  export type Closure = z.infer<typeof Closure>

  export const ON_BLOCK = ["end_turn", "continue"] as const
  export const OnBlock = z.enum(ON_BLOCK)
  export type OnBlock = z.infer<typeof OnBlock>

  const Limit = z.strictObject({ default: z.number().int(), min: z.number().int(), max: z.number().int() })

  export const PolicyBlockDefaults = z.strictObject({
    onBlock: z.array(OnBlock).min(1),
    default: OnBlock,
    perTurnLimit: Limit,
    perSessionLimit: Limit,
  })
  export type PolicyBlockDefaults = z.infer<typeof PolicyBlockDefaults>

  const PROGRAM_NAME = /^[A-Za-z0-9._+-]+$/

  export const TrustedProgram = z.strictObject({
    name: z.string().min(1).max(128).regex(PROGRAM_NAME),
    pathGlob: z.string().min(1).max(1024),
  })
  export type TrustedProgram = z.infer<typeof TrustedProgram>

  export const StoredControl = z.strictObject({
    id: Id,
    version: z.number().int().min(1),
    params: z.record(z.string(), z.unknown()).default({}),
    onBlock: OnBlock.optional(),
  })
  export type StoredControl = z.infer<typeof StoredControl>

  export function paramsSchema(sensitiveGroups: readonly string[]) {
    return z.strictObject({
      trustedPrograms: z.array(TrustedProgram).max(100).optional(),
      readOnlyTools: z.array(z.string().min(1).max(256)).max(500).optional(),
      groups: z
        .array(z.string().refine((group) => sensitiveGroups.includes(group), "unknown sensitive file group"))
        .min(1)
        .optional(),
    })
  }

  const Examples = z.strictObject({
    allowed: z.array(z.string().min(1)).min(1),
    denied: z.array(z.string().min(1)).min(1),
  })

  export const OPERAND_RULES = [
    "date_format_only",
    "sed_script_no_execute_or_write",
    "script_block_read_only",
    "set_display_only",
    "test_expression_safe",
    "pager_no_commands",
    "runs_listed_read_command",
    "for_body_read_only",
  ] as const

  const optionNames = z.array(z.string().regex(/^-{1,2}[A-Za-z0-9@][A-Za-z0-9-]*$/))
  const shortLetters = z.string().regex(/^[A-Za-z0-9@]*$/)

  export const Options = z.strictObject({
    style: z.enum(["gnu", "posix", "words", "any"]).optional(),
    short: shortLetters.optional(),
    shortValue: shortLetters.optional(),
    shortOptional: shortLetters.optional(),
    long: optionNames.optional(),
    longValue: optionNames.optional(),
    longOptional: optionNames.optional(),
    longTwoValues: optionNames.optional(),
    numeric: z.boolean().optional(),
  })
  export type Options = z.infer<typeof Options>

  export const Program = z.strictObject({
    name: z.string().min(1),
    aliases: z.array(z.string().min(1)).optional(),
    options: Options.optional(),
    deniedFlags: z.array(z.string().min(1)).optional(),
    deniedFlagPrefixes: z.array(z.string().min(1)).optional(),
    requiredAnyFlag: z.array(z.string().min(1)).optional(),
    operandsRequireAnyFlag: z.array(z.string().min(1)).optional(),
    firstOperand: z.array(z.string().min(1)).optional(),
    maxOperands: z.number().int().min(0).optional(),
    operandRule: z.enum(OPERAND_RULES).optional(),
    examples: Examples,
    get subcommands(): z.ZodOptional<z.ZodArray<typeof Program>> {
      return z.array(Program).min(1).optional()
    },
  })
  export type Program = z.infer<typeof Program>

  export const AllowList = z.strictObject({
    control: z.literal("read_only"),
    version: z.number().int().min(1),
    tools: z.strictObject({
      allowed: z.array(z.string().min(1)).min(1),
      allowedUnlessNoNetwork: z.array(z.string().min(1)),
      denied: z.array(z.string().min(1)),
      mcpAndPlugins: z.literal("deny_unless_marked_read_only"),
    }),
    shell: z.strictObject({
      rules: z.array(z.string().min(1)).min(1),
      posix: z.array(Program).min(1),
      git: z.strictObject({
        refusedGlobalFlags: z.array(z.string().min(1)).min(1),
        globalOptions: Options,
        riskyRepositoryConfig: z.array(z.string().min(1)).min(1),
        subcommands: z.array(Program).min(1),
      }),
      powershell: z.strictObject({
        cmdlets: z.array(Program).min(1),
        stringMethods: z.array(z.string().min(1)).min(1),
        refused: z.array(z.string().min(1)).min(1),
      }),
      cmd: z.array(Program).min(1),
    }),
  })
  export type AllowList = z.infer<typeof AllowList>
}
