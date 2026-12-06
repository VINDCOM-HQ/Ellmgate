export const INITIAL_TURN_COUNT = 20

type Identified = { id: string }

export const turnsBefore = <T extends Identified>(turns: readonly T[], id: string): T[] => {
  const at = turns.findIndex((turn) => turn.id === id)
  return at < 0 ? [...turns] : turns.slice(0, at)
}

export const turnAfter = <T extends Identified>(turns: readonly T[], id: string): T | undefined => {
  const at = turns.findIndex((turn) => turn.id === id)
  return at < 0 ? undefined : turns[at + 1]
}

export const turnsBeforeRevert = <T extends Identified>(turns: readonly T[], revertId: string | undefined): T[] =>
  revertId ? turnsBefore(turns, revertId) : [...turns]

export const turnsFrom = <T>(turns: readonly T[], start: number): readonly T[] => {
  if (start <= 0) return turns
  return turns.slice(start)
}

export const openingTurnStart = (count: number): number => Math.max(0, count - INITIAL_TURN_COUNT)

export type StepTarget = { kind: "none" } | { kind: "latest" } | { kind: "index"; index: number }

export const stepTarget = (input: { count: number; currentIndex: number; offset: number }): StepTarget => {
  if (input.count === 0) return { kind: "none" }
  const fromNowhere = input.offset > 0 ? 0 : input.count - 1
  const index = input.currentIndex < 0 ? fromNowhere : input.currentIndex + input.offset
  if (index < 0 || index >= input.count) return { kind: "none" }
  if (index === input.count - 1) return { kind: "latest" }
  return { kind: "index", index }
}
