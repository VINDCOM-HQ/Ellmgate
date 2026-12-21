export namespace LinearTime {
  export const SCALE = 4
  export const MAX_GROWTH = 8
  export const TEST_TIMEOUT_MS = 60_000
  const RUNS = 5
  const MIN_SAMPLE_MS = 40
  const MAX_REPEATS = 64
  const ATTEMPTS = 3

  export type Measurement = {
    readonly baseMs: number
    readonly scaledMs: number
    readonly growth: number
    readonly repeats: number
  }

  type Timing = {
    readonly now: () => number
    readonly prepare: () => void
  }

  type Sample = (run: () => void, repeats: number) => number

  const systemTiming: Timing = {
    now: () => performance.now(),
    prepare: () => Bun.gc(true),
  }

  function elapsedMs(run: () => void, repeats: number, timing: Timing): number {
    timing.prepare()
    const started = timing.now()
    for (let round = 0; round < repeats; round += 1) run()
    return timing.now() - started
  }

  function repeatsFor(run: () => void, sample: Sample): number {
    const next = (repeats: number): number =>
      repeats >= MAX_REPEATS || sample(run, repeats) >= MIN_SAMPLE_MS ? repeats : next(repeats * 2)
    return next(1)
  }

  function fastestPair(base: () => void, scaled: () => void, repeats: number, sample: Sample): readonly [number, number] {
    const samples = Array.from({ length: RUNS }, () => [sample(base, repeats), sample(scaled, repeats)] as const)
    return [Math.min(...samples.map(([ms]) => ms)), Math.min(...samples.map(([, ms]) => ms))]
  }

  function once(runBase: () => void, runScaled: () => void, sample: Sample): Measurement {
    const repeats = repeatsFor(runBase, sample)
    const [baseMs, scaledMs] = fastestPair(runBase, runScaled, repeats, sample)
    return { baseMs, scaledMs, growth: scaledMs / Math.max(baseMs, Number.EPSILON), repeats }
  }

  function lowest(
    runBase: () => void,
    runScaled: () => void,
    sample: Sample,
    attempt: number,
    best: Measurement | null,
  ): Measurement {
    const current = once(runBase, runScaled, sample)
    const kept = best && best.growth <= current.growth ? best : current
    return kept.growth < MAX_GROWTH || attempt >= ATTEMPTS ? kept : lowest(runBase, runScaled, sample, attempt + 1, kept)
  }

  export function measure<T>(
    build: (scale: number) => T,
    run: (input: T) => void,
    timing: Timing = systemTiming,
  ): Measurement {
    const base = build(1)
    const scaled = build(SCALE)
    const runBase = () => run(base)
    const runScaled = () => run(scaled)
    runBase()
    runScaled()
    return lowest(runBase, runScaled, (work, repeats) => elapsedMs(work, repeats, timing), 1, null)
  }
}
