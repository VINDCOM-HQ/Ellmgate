const Z_95 = 1.959963984540054

export type PassRate = {
  readonly passes: number
  readonly runs: number
  readonly rate: number
  readonly wilsonLower: number
}

export function passRate(passes: number, runs: number): PassRate {
  if (runs <= 0) return { passes: 0, runs: 0, rate: 0, wilsonLower: 0 }
  const p = passes / runs
  const z2 = Z_95 * Z_95
  const centre = p + z2 / (2 * runs)
  const margin = Z_95 * Math.sqrt((p * (1 - p)) / runs + z2 / (4 * runs * runs))
  const lower = (centre - margin) / (1 + z2 / runs)
  return { passes, runs, rate: p, wilsonLower: Math.max(0, lower) }
}

export function meetsThreshold(rate: PassRate, minPassRate: number): boolean {
  return rate.runs > 0 && rate.rate >= minPassRate
}

export function percentile(values: readonly number[], fraction: number): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(fraction * sorted.length) - 1))
  return sorted[index] ?? 0
}
