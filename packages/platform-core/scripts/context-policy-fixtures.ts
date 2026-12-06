import path from "node:path"
import { ContextPolicy } from "../src/schemas/context-policy"

type FixtureInput = {
  readonly name: string
  readonly runtime: ContextPolicy.Runtime
  readonly context: number
  readonly input?: number
  readonly output: number
  readonly promptTokens: number
  readonly thresholdPercent: number | null
}

type FixtureCase = FixtureInput & { readonly usable: number; readonly expected: boolean }

export type ContextPolicyFixtures = {
  readonly version: 1
  readonly generatedBy: string
  readonly unknownModelContextTokens: number
  readonly rules: readonly string[]
  readonly messages: {
    readonly overflow: string
    readonly overflowAutoOff: string
    readonly compacted: string
  }
  readonly cases: readonly FixtureCase[]
}

export const FIXTURES_PATH = path.join(import.meta.dir, "..", "src", "schemas", "context-policy-fixtures.json")

const RULES: readonly string[] = [
  "usable (engine_*): input when input > 0, else context - min(output, 32000), where output <= 0 reserves 32000. engine_real and engine_headroom treat context <= 0 as unknown and return false. engine_estimate uses unknownModelContextTokens (128000, the default the gateway also applies to a model the catalogue does not know) when context <= 0.",
  "usable (gateway, assistant): context - output, floored at 0. context <= 0 returns false.",
  "Any runtime returns false when usable <= 0.",
  "ratio: thresholdPercent / 100 when set (50 to 95), else the default: engine_real 1.0, engine_estimate 0.9, engine_headroom 0.7, gateway 0.85, assistant 0.85. engine_headroom uses min(0.7, thresholdPercent / 100).",
  "expected (engine_real, engine_estimate, gateway, assistant): promptTokens > usable * ratio, the compaction trigger.",
  "expected (engine_headroom): promptTokens < usable * ratio, meaning real usage is comfortably below the limit.",
  "Compute usable * ratio in IEEE double precision, with ratio = thresholdPercent / 100 evaluated first.",
]

const inputs: readonly FixtureInput[] = [
  {
    name: "engine_real_default_over",
    runtime: "engine_real",
    context: 100_000,
    output: 8_000,
    promptTokens: 92_001,
    thresholdPercent: null,
  },
  {
    name: "engine_real_default_at_limit",
    runtime: "engine_real",
    context: 100_000,
    output: 8_000,
    promptTokens: 92_000,
    thresholdPercent: null,
  },
  {
    name: "engine_real_large_output_capped",
    runtime: "engine_real",
    context: 400_000,
    output: 128_000,
    promptTokens: 368_001,
    thresholdPercent: null,
  },
  {
    name: "engine_real_explicit_input",
    runtime: "engine_real",
    context: 400_000,
    input: 272_000,
    output: 128_000,
    promptTokens: 272_001,
    thresholdPercent: null,
  },
  {
    name: "engine_real_threshold_70_over",
    runtime: "engine_real",
    context: 100_000,
    output: 8_000,
    promptTokens: 64_401,
    thresholdPercent: 70,
  },
  {
    name: "engine_real_threshold_70_double_precision_edge",
    runtime: "engine_real",
    context: 100_000,
    output: 8_000,
    promptTokens: 64_400,
    thresholdPercent: 70,
  },
  {
    name: "engine_real_threshold_50_exactly_at",
    runtime: "engine_real",
    context: 100_000,
    output: 8_000,
    promptTokens: 46_000,
    thresholdPercent: 50,
  },
  {
    name: "engine_real_threshold_95_under",
    runtime: "engine_real",
    context: 200_000,
    output: 32_000,
    promptTokens: 159_000,
    thresholdPercent: 95,
  },
  {
    name: "engine_real_threshold_50_over",
    runtime: "engine_real",
    context: 200_000,
    output: 0,
    promptTokens: 84_001,
    thresholdPercent: 50,
  },
  {
    name: "engine_real_unknown_context",
    runtime: "engine_real",
    context: 0,
    output: 8_000,
    promptTokens: 10_000_000,
    thresholdPercent: null,
  },
  {
    name: "engine_real_window_smaller_than_reservation",
    runtime: "engine_real",
    context: 16_000,
    output: 32_000,
    promptTokens: 1,
    thresholdPercent: null,
  },
  {
    name: "engine_estimate_default_over",
    runtime: "engine_estimate",
    context: 100_000,
    output: 8_000,
    promptTokens: 82_801,
    thresholdPercent: null,
  },
  {
    name: "engine_estimate_default_at",
    runtime: "engine_estimate",
    context: 100_000,
    output: 8_000,
    promptTokens: 82_800,
    thresholdPercent: null,
  },
  {
    name: "engine_estimate_fallback_context",
    runtime: "engine_estimate",
    context: 0,
    output: 0,
    promptTokens: 86_401,
    thresholdPercent: null,
  },
  {
    name: "engine_estimate_fallback_context_at_limit",
    runtime: "engine_estimate",
    context: 0,
    output: 0,
    promptTokens: 86_400,
    thresholdPercent: null,
  },
  {
    name: "engine_estimate_threshold_60_over",
    runtime: "engine_estimate",
    context: 128_000,
    output: 16_384,
    promptTokens: 66_971,
    thresholdPercent: 60,
  },
  {
    name: "engine_estimate_threshold_60_under",
    runtime: "engine_estimate",
    context: 128_000,
    output: 16_384,
    promptTokens: 66_969,
    thresholdPercent: 60,
  },
  {
    name: "engine_estimate_threshold_95_over",
    runtime: "engine_estimate",
    context: 100_000,
    output: 8_000,
    promptTokens: 87_401,
    thresholdPercent: 95,
  },
  {
    name: "engine_headroom_default_true",
    runtime: "engine_headroom",
    context: 100_000,
    output: 0,
    promptTokens: 40_000,
    thresholdPercent: null,
  },
  {
    name: "engine_headroom_default_false",
    runtime: "engine_headroom",
    context: 100_000,
    output: 0,
    promptTokens: 60_000,
    thresholdPercent: null,
  },
  {
    name: "engine_headroom_threshold_50_lowers",
    runtime: "engine_headroom",
    context: 100_000,
    output: 20_000,
    promptTokens: 40_000,
    thresholdPercent: 50,
  },
  {
    name: "engine_headroom_threshold_50_true",
    runtime: "engine_headroom",
    context: 100_000,
    output: 20_000,
    promptTokens: 35_000,
    thresholdPercent: 50,
  },
  {
    name: "engine_headroom_threshold_90_capped_at_70",
    runtime: "engine_headroom",
    context: 100_000,
    output: 20_000,
    promptTokens: 60_000,
    thresholdPercent: 90,
  },
  {
    name: "engine_headroom_unknown_context",
    runtime: "engine_headroom",
    context: 0,
    output: 0,
    promptTokens: 1,
    thresholdPercent: null,
  },
  {
    name: "gateway_default_over",
    runtime: "gateway",
    context: 128_000,
    output: 16_384,
    promptTokens: 94_874,
    thresholdPercent: null,
  },
  {
    name: "gateway_default_under",
    runtime: "gateway",
    context: 128_000,
    output: 16_384,
    promptTokens: 94_873,
    thresholdPercent: null,
  },
  {
    name: "gateway_threshold_50_over",
    runtime: "gateway",
    context: 200_000,
    output: 64_000,
    promptTokens: 68_001,
    thresholdPercent: 50,
  },
  {
    name: "gateway_threshold_50_at",
    runtime: "gateway",
    context: 200_000,
    output: 64_000,
    promptTokens: 68_000,
    thresholdPercent: 50,
  },
  {
    name: "gateway_threshold_95_over",
    runtime: "gateway",
    context: 1_000_000,
    output: 32_000,
    promptTokens: 919_601,
    thresholdPercent: 95,
  },
  {
    name: "gateway_output_uncapped",
    runtime: "gateway",
    context: 400_000,
    output: 128_000,
    promptTokens: 231_201,
    thresholdPercent: null,
  },
  {
    name: "gateway_unknown_context",
    runtime: "gateway",
    context: 0,
    output: 8_192,
    promptTokens: 5_000_000,
    thresholdPercent: null,
  },
  {
    name: "gateway_output_exceeds_context",
    runtime: "gateway",
    context: 8_000,
    output: 16_000,
    promptTokens: 1,
    thresholdPercent: null,
  },
  {
    name: "assistant_default_over",
    runtime: "assistant",
    context: 128_000,
    output: 8_192,
    promptTokens: 101_840,
    thresholdPercent: null,
  },
  {
    name: "assistant_default_under",
    runtime: "assistant",
    context: 128_000,
    output: 8_192,
    promptTokens: 101_836,
    thresholdPercent: null,
  },
  {
    name: "assistant_threshold_70_over",
    runtime: "assistant",
    context: 200_000,
    output: 8_192,
    promptTokens: 134_266,
    thresholdPercent: 70,
  },
  {
    name: "assistant_threshold_70_under",
    runtime: "assistant",
    context: 200_000,
    output: 8_192,
    promptTokens: 134_265,
    thresholdPercent: 70,
  },
  {
    name: "assistant_threshold_95_under",
    runtime: "assistant",
    context: 128_000,
    output: 8_192,
    promptTokens: 113_817,
    thresholdPercent: 95,
  },
  {
    name: "assistant_unknown_context",
    runtime: "assistant",
    context: 0,
    output: 8_192,
    promptTokens: 1,
    thresholdPercent: null,
  },
]

function toCase(input: FixtureInput): FixtureCase {
  const limits = { context: input.context, input: input.input, output: input.output }
  return {
    ...input,
    usable: ContextPolicy.usableTokens(input.runtime, limits),
    expected: ContextPolicy.evaluate(input.runtime, limits, input.promptTokens, input.thresholdPercent),
  }
}

export function buildFixtures(): ContextPolicyFixtures {
  return {
    version: 1,
    generatedBy: "packages/platform-core/scripts/context-policy-fixtures.ts",
    unknownModelContextTokens: ContextPolicy.UNKNOWN_MODEL_CONTEXT_TOKENS,
    rules: RULES,
    messages: {
      overflow: ContextPolicy.overflowMessage(false),
      overflowAutoOff: ContextPolicy.overflowMessage(true),
      compacted: ContextPolicy.COMPACTED_NOTICE,
    },
    cases: inputs.map(toCase),
  }
}

export function serialiseFixtures(fixtures: ContextPolicyFixtures): string {
  return `${JSON.stringify(fixtures, null, 2)}\n`
}

if (import.meta.main) {
  await Bun.write(FIXTURES_PATH, serialiseFixtures(buildFixtures()))
  process.stdout.write(`wrote ${FIXTURES_PATH}\n`)
}
