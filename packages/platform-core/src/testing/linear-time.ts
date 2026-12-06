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

  function elapsedMs(run: () => void, repeats: number): number {
    Bun.gc(true)
    const started = performance.now()
    for (let round = 0; round < repeats; round += 1) run()
    return performance.now() - started
  }

  function repeatsFor(run: () => void): number {
    const next = (repeats: number): number =>
      repeats >= MAX_REPEATS || elapsedMs(run, repeats) >= MIN_SAMPLE_MS ? repeats : next(repeats * 2)
    return next(1)
  }

  function fastestPair(base: () => void, scaled: () => void, repeats: number): readonly [number, number] {
    const samples = Array.from({ length: RUNS }, () => [elapsedMs(base, repeats), elapsedMs(scaled, repeats)] as const)
    return [Math.min(...samples.map(([ms]) => ms)), Math.min(...samples.map(([, ms]) => ms))]
  }

  function once(runBase: () => void, runScaled: () => void): Measurement {
    const repeats = repeatsFor(runBase)
    const [baseMs, scaledMs] = fastestPair(runBase, runScaled, repeats)
    return { baseMs, scaledMs, growth: scaledMs / Math.max(baseMs, Number.EPSILON), repeats }
  }

  function lowest(runBase: () => void, runScaled: () => void, attempt: number, best: Measurement | null): Measurement {
    const current = once(runBase, runScaled)
    const kept = best && best.growth <= current.growth ? best : current
    return kept.growth < MAX_GROWTH || attempt >= ATTEMPTS ? kept : lowest(runBase, runScaled, attempt + 1, kept)
  }

  export function measure<T>(build: (scale: number) => T, run: (input: T) => void): Measurement {
    const base = build(1)
    const scaled = build(SCALE)
    const runBase = () => run(base)
    const runScaled = () => run(scaled)
    runBase()
    runScaled()
    return lowest(runBase, runScaled, 1, null)
  }
}
