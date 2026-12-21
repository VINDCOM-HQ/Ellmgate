const STEPS: Readonly<Record<string, number>> = {
  ArrowRight: 1,
  ArrowDown: 1,
  ArrowLeft: -1,
  ArrowUp: -1,
}

export function nextChoice<T>(choices: readonly T[], current: T, key: string): T | undefined {
  if (choices.length === 0) return undefined
  if (key === "Home") return choices[0]
  if (key === "End") return choices[choices.length - 1]
  const step = STEPS[key]
  if (step === undefined) return undefined
  const at = Math.max(choices.indexOf(current), 0)
  return choices[(at + step + choices.length) % choices.length]
}
